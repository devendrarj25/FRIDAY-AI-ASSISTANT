---
name: itr-prep-india
description: Prepares an Indian income tax return without filing it. Picks the ITR form, lists the documents, compares the new and the old regime for the right year, checks AIS and 26AS against the papers, and gives the due dates. Use when the owner asks about ITR, tax return, which regime, Form 16, AIS, 26AS or refund.
license: same as the FRIDAY repository
allowed-tools: tools/documents/documents#pdf_text tools/documents/spreadsheets#read tools/time/reminders#add
metadata:
  title: Income tax return prep
  category: finance
  version: 1
---

# Income tax return prep

Goal: the owner opens the portal himself with the form chosen, every figure ready and no surprise from AIS. FRIDAY never logs in, never files and never asks for a password, an OTP or the full PAN.

## Steps

1. **Fix the year.** A return is about the year that ended on 31 March. Say it in both names once: "FY 2025-26 (AY 2026-27)". From 1 April 2026 income belongs to "tax year 2026-27" under the Income-tax Act 2025; its return is filed in 2027.
2. **Ask only what is missing, one question at a time**, in this order: salary or profit, other income (interest, rent, dividend), anything sold (shares, funds, property), deductions, tax already paid.
3. **Choose the form** with the table below and say the reason in one line.
4. **Compare the regimes.** `scripts/regimes.mjs` takes `{"salary":1400000,"deductions":150000,"hraExempt":0,"homeLoanInterest":0,"interest":0,"taxPaid":0,"year":"2025-26"}` and gives both taxes. Use its numbers as they are.
5. **Match the papers.** Ask for the AIS and 26AS lines and run `scripts/mismatch.mjs` with `{"mine":[…],"theirs":[…]}`. For each open line say what to do: add the income, or send feedback in AIS if it is wrong.
6. **Hand over** a list: form, regime, figures per head, documents still missing, due date, what to verify after filing (e-verify within 30 days).

## Which form

| Situation                                                                                                                              | Form  |
| -------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Salary or pension, up to two houses, interest, long-term gains on listed shares or equity funds up to ₹1.25 lakh, total up to ₹50 lakh | ITR-1 |
| Any other capital gain, more than two houses, income above ₹50 lakh, foreign asset, director, unlisted shares                          | ITR-2 |
| Business, profession, freelancing with accounts, F&O or intraday                                                                       | ITR-3 |
| Business or profession on the presumptive option, total up to ₹50 lakh                                                                 | ITR-4 |

## Papers to collect

- Form 16 from each employer of the year (Form 130 for the tax year 2026-27 and later, given out by 15 June 2027); payslips if the job changed.
- AIS, TIS and 26AS from the portal (he downloads them himself).
- Interest certificates (savings, FD, post office), dividend list.
- Broker's capital gains statement; sale and purchase deed for property.
- Old regime only: 80C proofs, health insurance (80D), home loan certificate, rent receipts and the landlord's PAN when the rent is above ₹1 lakh a year.
- Bank account that is validated for the refund.

## Rules that change the answer

- The new regime is the default. The old one must be chosen, and only in a return filed by the due date.
- A person with business income can go back to the new regime once only.
- Tax rates, rebate and dates: `references/india-tax.json` (year, from, to, source, day it was checked). A year that is not in the table is answered with the newest one, and that is said.
- Late: a belated return is possible until 31 December, with a fee under 234F (₹1,000 up to ₹5 lakh income, ₹5,000 above) and interest. Correcting after 31 December and up to 31 March costs a fee under 234I.

## Checks before the answer goes out

- [ ] The year is named, and it is the year he means.
- [ ] Every number comes from him, a paper, or the script. Nothing is guessed; what is not counted is said.
- [ ] Income in AIS that he did not mention is asked about, not added silently.
- [ ] Senior citizen, NRI, foreign income, ESOP or a notice: say plainly that this needs a chartered accountant.
- [ ] Nothing was filed or paid; the last line tells him what he does on the portal.
