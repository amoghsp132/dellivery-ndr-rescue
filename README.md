# RescueOS: NDR Rescue for Dellivery

An agent that messages customers after a failed cash-on-delivery attempt, fixes the problem in English, Hinglish, Hindi or Tamil, and writes the result to the TMS. The NDR desk watches every conversation and can take over.

- **Live app:** _add your Render URL here_
- **Welcome page:** `/`, with a light and dark theme and the two logins.
- **Customer login:** `/customer`. Needs the AWB and the last 4 digits of the phone. The page lists demo customers; pick one to fill in the form.
- **Admin login (ops console):** `/admin`. User `ops`, password `rescue-demo` (synthetic data only).
- **Design:** [ARCHITECTURE.md](ARCHITECTURE.md). **Discovery note:** [docs/discovery.md](docs/discovery.md).

## Run it

Needs Node 22.13 or newer. The only dependency is Express.

```bash
npm install
cp .env.example .env
node --env-file=.env --disable-warning=ExperimentalWarning src/server.js   # http://localhost:3000
```

Without `TMS_API_KEY` the app runs on a built-in mock TMS that fails on purpose, and the console says so. To use the sandbox, run `npm run tenant` and put the key it prints in `.env`.

| Command | What it does |
|---|---|
| `npm test` | Tests for the TMS client, the agent, the LLM fallback and the HTTP hooks |
| `npm run eval` | Plays the 300 sample conversations and scores the resulting TMS state |
| `npm run eval:holdout` | 188 phrasings that are not in the pilot pack |
| `npm run llm-check` | Shows what the LLM fallback adds on messages the rules cannot read. Needs the `LLM_` values in `.env` |
| `npm run smoke -- <app url>` | Plays 12 customers against a deployment, then reads each shipment back from the real sandbox |
| `npm run smoke -- --local` | The same, with the app started on this computer |

## Test hooks

Enabled by `EVAL_HOOKS=true`.

- `POST /api/eval/conversations` with `{"awb", "tms_api_key"}` returns `{"conversation_id", "messages": [{"text"}]}`
- `POST /api/eval/conversations/{id}/messages` with `{"text"}` returns `{"messages": [{"text"}]}` after the TMS write has finished

The hooks always use the TMS at `TMS_BASE_URL` with the key they are given. The key stays in memory; it is never stored or logged. An empty `text` stands for "the customer did not reply": the first gives the one reminder, the next hands the chat to the desk. After an opt-out, `messages` is empty.

## Feature status

| | Feature | Status |
|---|---|---|
| M1 | Discovery note | Done |
| M2 | TMS client: retries, backoff, rate limit, pagination, idempotency | Done |
| M3 | Agent: opens by failure reason, four languages, confirms before writing, one reminder, polite close | Done |
| M4 | Write-back and per-shipment timeline | Done |
| M5 | Ops console: dashboard, inbox with filters and takeover, NDR queue, reports with CSV, TMS write log | Done |
| M6 | PII masking, no promises, STOP | Done |
| G1 | Eval harness, cost per rescue | Done |
| G2 | Config per brand (`config/brands.json`): tone, allowed actions, languages | Done, edited in the file |
| Bonus | Pincode serviceability check; Hindi and Tamil script replies | Done |
| Bonus | Outbound voice call | Not built |

## Results

| Set | Correct outcome |
|---|---|
| 300 sample conversations | 300 / 300 (288 on the first run) |
| Own phrasings, round 1, first run | 85 / 87 |
| Own phrasings, round 2, first run | 38 / 42 |
| Own phrasings, round 3, first run | 48 / 55 |
| All three rounds after fixes | 188 / 188 |

The 300 samples are built from a small set of templates, and the rules were tuned on them, so 300/300 does not predict field accuracy. The first-run scores on new phrasings (171 of 184, about 93%) are the better guide. Runs use the mock TMS with 15% random 500s and 15% lost responses, and the LLM switched off.

Against the real TMS sandbox on 26 Dec 2026, `npm run smoke` passed 12 of 12 checks, each verified by reading the shipment back.

Cost per rescued shipment is about ₹0.26. This assumes ₹0.15 per business-initiated WhatsApp message (`WA_INR_PER_TEMPLATE`), which must be checked against the current rate card. It excludes desk time.

## Known limits

- On free hosting the disk is wiped when the service restarts, so conversation history is lost. Before messaging anyone the app reads the shipment, so an earlier STOP or booking in the TMS is still respected. A paid disk and `DB_PATH` keep the history.
- The customer login (AWB and 4 phone digits, with a limit on tries) suits a pilot. A real rollout should use the private chat link or an OTP.
- "Rescued" means the TMS accepted a saving outcome. A true rescue needs the courier's delivery scan, which the sandbox does not provide.
- The LLM fallback is optional. Free API tiers may use what they receive to improve the provider's products, so a real rollout needs a paid tier with a data agreement. Names, numbers and addresses are masked or withheld in either case.
- A re-attempt already booked is not changed by the agent. The request goes to the desk, because a second booking penalises the courier.
- Same-day cut-off times (10:00, 15:00, 19:00) are my assumption.
- Hindi and Tamil texts should be read by a native speaker before real use.

## AI usage log

| Part | How AI was used |
|---|---|
| Code, tests, UI and docs | Written with Claude (Anthropic) from the brief, kick-off transcript and TMS docs |
| Reply texts in Hindi, Hinglish and Tamil | Drafted by Claude |
| Runtime | Optional LLM, used only to classify masked messages that the rules cannot read. It never writes to customers or to the TMS |
