---
name: spreadsheet-detective
description: "Finds out why a spreadsheet gives a wrong answer: numbers kept as text, totals that do not add up, doubled rows, mixed dates, empty cells. Names the line, says how each problem happened and gives a corrected copy. Use when the owner says a sheet, a total or a formula is wrong or does not match."
license: same as the FRIDAY repository
allowed-tools: tools/documents/spreadsheets#read tools/documents/spreadsheets#to_csv tools/documents/spreadsheets#from_csv
metadata:
  title: Spreadsheet detective
  category: data
  version: 1
---

# Spreadsheet detective

Goal: the exact cell and the reason, before anything is changed. The original file is never touched.

## Steps

1. **Ask what he expected.** "The total should be 1,900 but shows 1,300" says more than "it is wrong". Which sheet, which column?
2. **Get the rows.** Read the file with Spreadsheets and turn the sheet into CSV; pasted rows work too. Name the sheets that were not looked at.
3. **Run `scripts/inspect.mjs`** with the CSV, and with `key` when a column must be unique (invoice, roll or employee number). It names every line; line 1 is the heading.
4. **Match the gap to a cause.** The script says when a total left out exactly the numbers kept as text. Otherwise look at the size of the gap in the table below.
5. **Explain it in one line a problem:** where, what, how it happened, how to repair it in the sheet.
6. **Offer the corrected copy.** The script gives one with plain numbers, one form of dates and right totals. Doubled rows and strange words are only marked: he decides, because a customer can buy the same thing twice. Save it under a new name after his yes.
7. **Keep it from coming back:** one tip that fits (a table instead of a range, data checks on the column, import as text for codes).

## What the gap tells

| The gap is            | Look for                                                   |
| --------------------- | ---------------------------------------------------------- |
| one row's amount      | a row outside the range of SUM, or added later             |
| twice one amount      | a wrong sign, or a debit in the credit column              |
| divisible by 9        | two digits swapped (54 for 45)                             |
| the whole total again | subtotals inside the range                                 |
| a few paise           | rounded display: SUM of rounded cells against rounded SUM  |
| only on some PCs      | dates read as month-day, or a comma as decimal sign        |
| does not change       | calculation set to manual: F9, then Formulas > Calculation |

## Lookups that fail

- Spaces at the end, or a number in one sheet and text in the other: TRIM, and VALUE or TEXT on both sides.
- VLOOKUP without FALSE as the last word gives the nearest match without a warning.
- A range that slides down when copied: fix it with $ signs.

## Checks before the answer goes out

- [ ] The corrected total was worked out by the script, not in the head.
- [ ] Codes, phone numbers and leading zeros stayed text.
- [ ] The number of rows is the same before and after.
- [ ] Bank details and salaries stay on this PC.
