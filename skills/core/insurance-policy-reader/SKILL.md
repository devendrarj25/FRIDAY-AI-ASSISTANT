---
name: insurance-policy-reader
description: Reads an Indian health or other insurance policy and tells what it really covers. Lists waiting periods, room rent limit, co-payment, exclusions and the claim path with a quote and page for each, and works out what a hospital bill would leave to pay. Use for read my policy, is this covered, room rent limit, claim rejected, insurance fine print.
license: same as the FRIDAY repository
allowed-tools: tools/documents/pdf-studio#page_text tools/documents/pdf-studio#ocr tools/documents/documents#make
metadata:
  title: Insurance policy reader
  category: finance
  version: 1
---

# Insurance policy reader

Goal: the owner knows before the hospital, not in it, what he will pay himself. Every statement about the policy quotes it with its page. The policy stays on this PC.

## Steps

1. **Get the policy wording**, not the brochure: PDF text with pages. The schedule (names, sum insured, dates) and the wording are two papers; ask for the one that is missing.
2. **Run `scripts/policy.mjs`** with `{"policy":"<text, pages separated by a line 'Page 3'>"}`. It finds twelve points with a quote and page.
3. **Read the quotes yourself.** The script finds the place, not the meaning. A point it did not find is "not in this text", never "not covered".
4. **Answer the question first**, then the table: point, what it means for him, quote, page.
5. **A bill in hand:** `{"bill":400000,"sumInsured":500000,"roomLimitPercent":1,"roomPerDay":8000,"copayPercent":10,"notCovered":20000}` shows step by step what is left to pay.
6. **A refused claim:** compare the reason in the letter with the clause it names; then draft the grievance with the quote.

## Words that cost money

- **Proportionate deduction:** a room above the limit cuts doctor, theatre and nursing in the same share.
- **Reasonable and customary:** the insurer may pay less than the bill; ask for the hospital's agreed rate.
- **Medically necessary, OPD, day care:** a stay under 24 hours is paid only if the treatment is on the day-care list.
- **Material change:** tell the insurer in writing about a new diagnosis at renewal if the wording asks for it.

## Claim path

1. Planned stay: pre-authorisation two to three days before. Emergency: tell the insurer within the hours the policy names (often 24).
2. Cashless: insurer's desk at the hospital; answer due within 1 hour, at discharge within 3 hours.
3. Reimbursement: discharge summary, bills with receipts, reports, prescriptions, cancelled cheque. Copies of everything.
4. Refused: insurer's grievance officer, then Bima Bharosa, then the ombudsman (free, within one year).

Limits by law, dates and sources: `references/health-rules.json`.

## Checks before the answer goes out

- [ ] Each claim about the policy has a quote and a page (or a line, when the text has no pages).
- [ ] The dates were checked: first policy start, breaks, portability.
- [ ] No promise that a claim will be paid. No advice to hide an illness.
- [ ] No diagnosis, and no name, policy number or illness repeated without need.
