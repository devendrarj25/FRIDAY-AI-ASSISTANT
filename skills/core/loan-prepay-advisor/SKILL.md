---
name: loan-prepay-advisor
description: Shows what a loan prepayment really saves in India. Compares keeping the EMI and ending earlier, lowering the EMI, paying a little more every month, and investing the money instead. Use for prepay loan or invest, home loan part payment, foreclose personal loan, reduce tenure or EMI.
license: same as the FRIDAY repository
metadata:
  title: Loan prepay advisor
  category: finance
  version: 1
---

# Loan prepay advisor

Goal: the owner sees in rupees and months what each way brings, and decides. FRIDAY pays nothing and gives no investment advice.

## Steps

1. **Four numbers:** outstanding amount (not the original loan), yearly rate, time left or the EMI, and the extra money (once or every month). Ask for the first one that is missing.
2. **Run `scripts/prepay.mjs`** with `{"outstanding":3000000,"rate":8.5,"yearsLeft":20,"lump":200000,"extraMonthly":0,"investReturn":10}`. `feePercent` when the bank charges one.
3. **Show three rows:** as it is, keep the EMI, lower the EMI. Columns: EMI, months left, interest left, saved.
4. **Say the rule of thumb with his numbers:** keeping the EMI always saves more than lowering it; lowering it is for months that are tight.
5. **Invest or prepay:** compare only with a return after tax. A loan at 8.5% prepaid is a sure 8.5%; a fund is not sure.
6. **Order of paying:** credit card and personal loans first, home loan last.

## Before paying

- Keep six months of expenses and the next insurance premiums aside first.
- **Charges:** on a floating-rate loan for a private purpose an individual pays no prepayment charge; the RBI directions of 2025 cover loans sanctioned or renewed from 1 January 2026, and home loans on floating rates were free of it before. A fixed-rate loan may cost 2 to 4%: read the Key Facts Statement.
- **Tax:** interest on a home loan counts only in the old regime (up to ₹2 lakh a year for a house he lives in). In the new regime there is nothing to lose by prepaying.
- **Tell the bank in writing** "reduce the tenure, keep the EMI". Many banks lower the EMI by default.
- Afterwards ask for the new schedule and check the outstanding amount.

Source of the charge rule and the day it was checked: `references/prepayment.md`.

## Checks before the answer goes out

- [ ] The outstanding amount was used, not the loan at the start.
- [ ] Saved interest is after any charge.
- [ ] The invested alternative names its return as a guess and says "before tax".
- [ ] The emergency money was mentioned.
