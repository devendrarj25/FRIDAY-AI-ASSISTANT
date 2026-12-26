---
name: consumer-complaint
description: Builds an Indian consumer complaint step by step with dates. Letter to the company, National Consumer Helpline 1915, then the right commission on e-Jagriti with fee and last day. Use for refund not given, defective product, not delivered, service refused, complaint against a shop, seller, airline or builder.
license: same as the FRIDAY repository
allowed-tools: tools/documents/documents#make tools/time/reminders#add
metadata:
  title: Consumer complaint
  category: law
  version: 1
---

# Consumer complaint

Goal: a complaint that is short, dated and proven, and a plan that goes one step up when the company does not answer. FRIDAY drafts; the owner sends and files.

## Steps

1. **Timeline first.** Ask for: what was bought, when, how much, what went wrong and when, what the company said. One question at a time; write each as a dated line.
2. **What does he want?** Refund, replacement, repair, or money for a loss. One main demand.
3. **Run `scripts/plan.mjs`** with `{"paid":45000,"day":"2026-09-10","company":"…","issue":"defective goods"}`: letter, dates, commission, fee, last day.
4. **Make the letter his:** fill the brackets with facts from the timeline. Facts, demand, date, next step. No anger, no threats beyond the law.
5. **Proof list:** bill, order page, warranty, photos with date, chats, call times, delivery slip, proof of sending.
6. **Escalate on the dates**, not before: letter, helpline, commission. Set the reminders if he wants them.

## Who else can help

| Matter              | Before the consumer commission                                           |
| ------------------- | ------------------------------------------------------------------------ |
| Bank, card, wallet  | RBI ombudsman, after 30 days without an answer                           |
| Insurance           | Bima Bharosa, insurance ombudsman                                        |
| Telephone, internet | the operator's appellate authority                                       |
| Flight              | AirSewa, then DGCA                                                       |
| Builder, flat       | the state's RERA authority; one of the two, not both for the same relief |
| Electricity         | the distributor's consumer forum, then the electricity ombudsman         |

Commission limits, fees, helpline and sources: `references/consumer-law.json`. If the fee matters to him, look at the live fee on e-Jagriti: it shows before payment.

## Checks before the answer goes out

- [ ] Bought for himself or for self-employment. Goods bought to resell are no consumer case.
- [ ] The commission follows the amount **paid**, not the claim.
- [ ] The last day (two years) stands in the answer.
- [ ] Every fact in the letter came from him; the rest are [brackets].
- [ ] No insult and no accusation of a crime against a named person.
