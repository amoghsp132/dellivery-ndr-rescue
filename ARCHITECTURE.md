# Architecture

```mermaid
flowchart LR
  TMS[(Dellivery TMS)] -- poll every 5 min --> O[Orchestrator]
  TMS -- webhook, used as a hint --> O
  O <--> C[Customer login and chat]
  O --> N[Rules reader<br/>local, sees raw text]
  O -. masked text, only if rules fail .-> L[LLM classifier]
  N --> P[Policy state machine]
  L --> P
  P --> W[Write ledger] -- Idempotency-Key --> TMS
  O <--> D[(SQLite)]
  D <--> K[RescueOS admin]
  K -- takeover, manual outcome --> O
```

One Node process, one SQLite file, one dependency (Express).

## One message, step by step

1. `orchestrator.receive` takes a lock on the shipment, so two quick messages cannot both book.
2. `agent/nlu.js` reads the text with rules: STOP, date, slot, address, pay online, return, abuse, money request.
3. If the rules find nothing, or only a weak word like "nahi" in a longer sentence, and the text is not address-like, `agent/llm.js` masks it and asks for a classification.
4. `agent/policy.js` merges the result into a draft and asks for what is missing, or asks the customer to confirm.
5. After a "yes", `tms/writer.js` saves the intent, sends it, and records the result.
6. The reply comes from fixed texts in `agent/replies.js`. "Done" is said only after the TMS accepted the write.

## No double bookings

| Risk | Protection |
|---|---|
| TMS applied the write but the response was lost | Every retry sends the same `Idempotency-Key`, a hash of NDR, action and payload |
| App restarts in the middle | The key is computed, not random, so it is the same after a restart |
| Customer says "yes" twice, or two chats run for one parcel | Lock per shipment, and a unique row per NDR and action in the ledger |
| Customer or desk picks another slot after booking | Refused by the ledger and handed to a person |
| All retries fail | Row stays `pending`, the customer is told it is not confirmed, a worker retries with the same key |

A retry that gets a 4xx is checked by reading the shipment back before it counts as rejected.

## What the sandbox really does

Checked on 26 Dec 2026. The docs do not say this, and it shaped the design.

| Behaviour | What we do |
|---|---|
| It accepts a second re-attempt for the same parcel | Our ledger is the only guard against a double booking |
| It accepts a re-attempt after a return, and the reverse | Same ledger, plus the desk rules |
| Reusing a key with a new body returns the old answer | The payload is part of the key |
| After STOP the NDR stays in the open feed, and only the shipment shows `opted_out` | We read the shipment before the first message |
| Any write after STOP returns 409 `OPTED_OUT` | We treat it as a STOP: no reply, chat closed |
| A new address or prepaid switch leaves the NDR open | The agent goes on to ask for a slot |
| Prepaid is `PREPAID_PENDING` until paid | The reply says "switched to online payment", not "paid" |

## TMS client

- Retries network errors, timeouts, 429 and 5xx: up to 8 attempts, exponential backoff with jitter. Other 4xx are not retried.
- Sliding window of 28 requests per minute per key (the limit is 30). `Retry-After` pauses the whole key.
- Live chats overtake polling, and polling may use only 75% of the window.
- The feed is walked until `next_page` is null. The webhook drops events, so it only speeds things up. Its body is not trusted: the NDR is read back from the TMS.

## Data model (SQLite)

| Table | Holds |
|---|---|
| `shipments` | Latest NDR per tenant and AWB |
| `conversations` | Status, outcome, language, draft state, reminder count, LLM cost |
| `messages` | Customer, agent and desk messages |
| `events` | Timeline per shipment. No addresses or phone numbers |
| `writes` | Ledger of TMS writes: key, payload, status, attempts. Unique on NDR and action |
| `opt_outs` | Hash of the phone number. For test-hook chats, the AWB, so test runs stay independent |

A tenant is a hash of the TMS key. The key itself is held in memory only.

## Safety

- **Promises:** the LLM returns labels, never sentences. All customer texts are fixed, and a guard checks every outgoing message, including those typed by the desk.
- **PII:** names, phone numbers, long digits and AWBs are masked in logs and prompts. Address-like text is never sent to an LLM.
- **STOP:** checked before anything else. It is stored locally first, so it holds even when the TMS is down, and then sent to the TMS. The desk cannot message the customer either.

## Trade-offs

| Choice | Why | Cost |
|---|---|---|
| Rules first, LLM as fallback | Predictable, free, testable, keeps addresses local | New phrasings need new rules or the LLM |
| Fixed reply texts | No invented promises, legal can review them | Less natural conversation |
| SQLite in one process | Simple to run in a five-day pilot | One instance only; Postgres and a queue are the next step |
| Changes after booking go to a person | A double booking penalises the courier | Some extra desk work |
| Address or prepaid is written first, then the slot is asked | A saved address is useful even if the customer stops replying | Two short confirmations |
