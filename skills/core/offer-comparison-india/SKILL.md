---
name: offer-comparison-india
description: Compares two or more Indian job offers as money that is really left in a year, with variable pay, bond, notice period, city cost and growth. Shows when the answer would change and the questions to ask before signing. Use for which offer should I take, compare job offers, CTC comparison, offer letter questions.
license: same as the FRIDAY repository
allowed-tools: tools/documents/documents#pdf_text tools/documents/documents#docx_text
metadata:
  title: Offer comparison India
  category: career
  version: 1
---

# Offer comparison India

Goal: one table with real yearly value, the one thing the choice hangs on, and the questions to ask before he signs.

## Steps

1. **Collect per offer:** CTC, variable part, joining bonus, city, rent and travel per month, days in the office, notice period, bond. Ask for the CTC first; the rest one at a time and only if it can change the result.
2. **Run `scripts/compare.mjs`** with `{"offers":[{"name":"A","ctc":1800000,"variable":300000,"variableChance":70,"rent":22000,"commute":3000},{"name":"B","ctc":1600000,"rent":12000}]}`.
3. **Show the table:** month in hand, year in hand, PF saved, living cost, what is left; then the same with no variable pay.
4. **Sensitivity in one line:** which single number would turn the result (variable paid at x%, rent above y).
5. **Beyond money:** score growth, manager and team, stability, hours, and place from 1 to 5 with his words. Do not add these to the rupees; put them beside.
6. **Recommend** one with the reason, and say what would change the recommendation.

## Read the offer letter for

- **Bond or training cost:** how much, for how long, does it shrink each month. A penalty far above the real cost is hard to enforce, but it can hold up papers.
- **Joining bonus:** taxed as salary, and usually paid back when he leaves within a year.
- **Variable pay:** company or own result, paid when, what was paid in the last two years.
- **Notice period:** buyout allowed, by whom, at which pay.
- **Gratuity, insurance and employer PF inside the CTC:** money he does not see in the month.
- **ESOP:** count as zero in the table unless there is a market for the shares; note vesting and exercise time.

## Questions to ask before answering an offer

1. What are the fixed and the variable parts, and what was the payout in the last two years?
2. What exactly will I be measured on after six months?
3. Which days and hours in the office, and is there on-call work?
4. Which laptop, travel and phone costs are paid?
5. When is the next salary review, and am I in it if I join now?
6. Is there a bond, a non-compete or a clawback? May I see the text first?
7. Until when may I answer?

## Checks before the answer goes out

- [ ] Same basis for every offer: in hand after tax, plus PF, minus living cost.
- [ ] A one-time joining bonus stands apart and is not in the yearly figure.
- [ ] What was assumed is listed.
- [ ] The result without variable pay is shown.
- [ ] No contact with either company; he decides and answers himself.
