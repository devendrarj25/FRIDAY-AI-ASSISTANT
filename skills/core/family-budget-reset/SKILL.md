---
name: family-budget-reset
description: Finds where a family's money goes from two or three months of bank or UPI statements, ties the sums, names the five largest leaks and makes a budget for next month. Use for cut our expenses, where does my money go, family budget, monthly savings plan, too many subscriptions.
license: same as the FRIDAY repository
allowed-tools: tools/documents/documents#csv_preview tools/documents/spreadsheets#read tools/documents/documents#pdf_text
metadata:
  title: Family budget reset
  category: finance
  version: 1
---

# Family budget reset

Goal: a budget the family can keep, built on what was really spent. The statement stays on this PC and is not stored by this skill.

## Steps

1. **Get the lines.** Bank or UPI statement as CSV, or pasted lines with a date, a name and an amount; three months is best. Mask account numbers.
2. **Run `scripts/leaks.mjs`** with `{"statement":"<text>","income":90000}`.
3. **Sort what was not sorted.** Ask about the three largest lines under "Not sorted" and correct the heads.
4. **Show:** heads per month, then the five leaks, each with what it costs a year.
5. **Agree on cuts, not on shame.** Per leak offer: stop, halve, or keep on purpose. The owner picks; people in the family are not judged.
6. **Next month's plan:** needs, wants, savings. Start from the real needs share; 50/30/20 is only a direction. Put savings on the day after pay day.
7. **One check a week:** a single number, what is left of "wants".

## Order when money is short

1. Rent, food, medicine, school. 2. Minimum of every loan so nothing is overdue. 3. The dearest debt first (credit card, 36 to 45% a year). 4. One month of expenses aside. 5. The rest.

## Checks before the answer goes out

- [ ] `check.ties` is true: the heads add up to the lines. Lines that were skipped are counted.
- [ ] Transfers between his own accounts, card bill payments and refunds are not counted twice; ask when a line looks like one.
- [ ] A yearly bill (insurance, school) is spread over twelve months.
- [ ] No name, account number or UPI id is repeated.
- [ ] The plan has a number for savings and a date.
