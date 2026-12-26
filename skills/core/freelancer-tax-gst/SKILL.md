---
name: freelancer-tax-gst
description: Answers a freelancer's or small business owner's tax questions in India with dated limits. Tells whether GST registration is needed, whether the presumptive option or real accounts costs less, how much advance tax is due and when, and what to do with clients abroad. Use for freelance tax, consultant tax, 44ADA, 44AD, advance tax, GST registration, LUT.
license: same as the FRIDAY repository
allowed-tools: tools/time/reminders#add
metadata:
  title: Freelancer tax and GST
  category: finance
  version: 1
---

# Freelancer tax and GST

Goal: three clear answers for this year: register for GST or not, which way of profit costs less, and what to pay by which date. FRIDAY registers, files and pays nothing.

## Steps

1. **Get four facts**, one question at a time if missing: yearly receipts (before expenses), kind of work (service or goods, and which profession), real expenses, TDS already cut. Ask about clients in other states and abroad only if goods are sold or GST is the question.
2. **Run `scripts/plan.mjs`** with `{"receipts":1800000,"expenses":400000,"tds":120000,"supply":"services","state":"Rajasthan"}`.
3. **GST first.** Say needed or not needed, the limit, and how far away it is. Below the limit a registration is a choice: input tax credit and bigger clients speak for it, monthly returns against it.
4. **Profit way.** Compare the presumptive profit with the real one. If real expenses are above half of a professional's receipts, real accounts may win, but then books are needed.
5. **Dates.** List the advance tax dates that are still ahead with the amount of each.
6. **Invoice.** For the bill itself use the GST invoice skill; for an export invoice add "Supply under LUT without payment of IGST".

## Decision tree

- Receipts above the limit, or goods to another state → registration within 30 days.
- Services to another state below ₹20 lakh → no registration needed.
- Client abroad, paid in foreign money → export: zero-rated. Below the limit it can go without a registration; with one, LUT every year.
- Listed profession and receipts up to ₹50 lakh (₹75 lakh with at most 5% cash) → 50% option allowed.
- Trader or other small business up to ₹2 crore (₹3 crore with at most 5% cash) → 8%, and 6% on digital receipts.
- Influencer, agent on commission, or anything not in the list → no 50% option.

Limits, dates and sources: `references/gst-and-presumptive.json` and `references/india-tax.json`.

## Checks before the answer goes out

- [ ] The year is named; the limit is the one of the state and of goods or services.
- [ ] Turnover counts all of one PAN together, exempt and export income too.
- [ ] The 50% option was offered only to a listed profession.
- [ ] Interest for late advance tax (1% a month) is said when a date has passed.
- [ ] Notice, foreign company, partnership or past years: this needs a chartered accountant.
