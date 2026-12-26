---
name: contract-redflags
description: Reads a freelance, service or non-disclosure contract for the side that does the work. Checks fourteen points such as payment day, rights, liability and termination, quotes each clause, and writes counter-text. Also counts how late an unpaid invoice is under the small enterprise rule. Use for check this contract, NDA, agreement red flags, client not paying.
license: same as the FRIDAY repository
allowed-tools: tools/documents/documents#pdf_text tools/documents/documents#docx_text
metadata:
  title: Contract red flags
  category: law
  version: 1
---

# Contract red flags

Goal: he signs with open eyes. One table with quotes, the three changes that matter most, and the text to send back. Not legal advice.

## Steps

1. **Ask which side he is on** and how much money is in it. The script reads for the one who does the work.
2. **Run `scripts/redflags.mjs`** with `{"contract":"<text>"}`. Fourteen points come back as red, look, missing or not said.
3. **Read every quote** and drop false alarms. The script finds words, not meaning; definitions at the front can change a clause.
4. **Rank by money:** payment day, rights before payment, unlimited liability, termination without pay. The rest is second.
5. **Counter-text:** for each of the top three: their sentence, his sentence, one line why. Friendly, no lecture.
6. **Nothing to give way on?** Say which points he can live with, so that there is something to trade.
7. **Late invoice:** `{"amount":120000,"accepted":"2026-09-01","agreedDays":30,"bankRate":5.5}` gives the due day, the days late and the interest.

## Counter-text to start from

- **Payment:** "Invoices are payable within 15 days. After that interest of 1.5% a month is due and the work may stop."
- **Rights:** "All rights in the deliverables pass to the Client on full payment. The Contractor keeps his own tools, libraries and know-how, and gives a licence to use them inside the deliverables."
- **Liability:** "Each side's total liability is limited to the fees paid in the six months before the claim."
- **Ending:** "Either side may end this contract with 15 days' written notice. Work done until then is paid."
- **Acceptance:** "A deliverable is accepted if no written objection comes within 7 days."
- **Changes:** "Work outside Annexure A is agreed in writing with price and date before it starts."

## An NDA should say

Who the two parties are, what the purpose is, what counts as confidential, what does not (public, already known, from others, asked by law), how long (two to five years), what happens to papers at the end, and that no licence is given. A one-sided NDA is fine if only one side talks. A penalty with a fixed sum is not.

Rules behind the points, with dates and sources: `references/contract-law.md`.

## Checks before the answer goes out

- [ ] Every flag has a quote; what was not found is "not in this text".
- [ ] The top three are named; the owner is not buried under fourteen points.
- [ ] Employment, shares, property, a guarantee or a sum that would hurt: a lawyer reads it first.
- [ ] Names and amounts of the contract stay in this chat.
