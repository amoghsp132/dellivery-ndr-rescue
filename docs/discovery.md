# Discovery note: NDR Rescue pilot

Sources: client brief, kick-off call, 2,000 NDR events, 300 sample conversations.

## Problem

About 18% of cash-on-delivery parcels fail on the first attempt. Each return costs the brand ₹150 to ₹200. The desk reaches about 35% of customers, usually after the courier has already marked the parcel for return.

## Users

| User | Needs |
|---|---|
| Customer | A quick fix in their own language, without a phone call |
| NDR desk (40 people, led by Fatima) | Only the cases that need a person, with full context |
| Head of operations (Ritu) | How many parcels were rescued, and what each one cost |
| TMS team (Karan) | No overload and no duplicate writes |
| Courier | One correct instruction on the next run |

## Today's process

Courier marks the failure, the desk exports a spreadsheet, a person calls, the result is typed in by hand. The weak point is speed: the call comes too late.

## What the data says

| Failure reason | Events | Share | Fix |
|---|---|---|---|
| Not reachable | 757 | 38% | New slot |
| Address issue | 462 | 23% | House number, landmark, pincode |
| Asked for later | 270 | 14% | New slot |
| Refused | 266 | 13% | Confirm the return, or deliver after all |
| Cash not ready | 245 | 12% | Prepaid, or a new slot |

- Of the 462 address cases, 176 (38%) are a pincode mismatch, so the pincode is checked before every address write.
- 1,015 of the 2,000 events are already second attempts. For these, the next failure probably means a return, so they matter most.

## Success metrics

| Metric | Now | Target (4 weeks) | Measured by |
|---|---|---|---|
| RTO rate, pilot brands | 31% | below 24% | TMS final status |
| Re-attempt success | not known | above 70% | Delivery scan after a booked re-attempt |
| Median time to resolve | not known | under 2 hours | First message to accepted write |
| First message after failure | hours | within 30 minutes | NDR time to first message |
| Cost per rescue | not known | under ₹10 | Messages, LLM and desk minutes |

Guardrails: zero double bookings, zero messages after STOP, zero promises of money.

To prove the effect, keep 10% of NDRs on today's process as a control group. Without it, a seasonal drop in returns would look like our result.

## Scope

**In:** chat in four languages; new slot, address, prepaid, return; one reminder; opt-out; ops console with takeover; timeline; cost.

**Out for the pilot:** real WhatsApp number (needs Meta template approval), voice calls, route planning, refunds and complaints, changing a booking after it is made, integration with brand systems.

## Risks

| Risk | Response |
|---|---|
| Duplicate re-attempt penalises a courier | Idempotency key, write ledger, one booking per NDR |
| TMS is slow or down | Retries, pending queue, honest message to the customer |
| Wrong reading of a message | Always confirm before writing; three misunderstandings go to the desk |
| Privacy | Masked prompts and logs; addresses never reach an LLM |
| Someone promises money | Fixed texts; the guard also covers the desk |
| Customers think it is a scam | Name the brand and item; never ask for an OTP or card number |

## Open questions for Dellivery

1. When do same-day slots close? I assumed 10:00, 15:00 and 19:00.
2. After an address change, does the courier retry automatically, or is a booked slot required?
3. Can the desk cancel a booked re-attempt? The TMS docs show no way to do it.
4. Does STOP for one brand apply to all brands? I assumed yes.
