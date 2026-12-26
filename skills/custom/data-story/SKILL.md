---
name: data-story
description: Reads a CSV or a sheet and tells its three most useful findings in plain words, each with its number, the chart that shows it and what to be careful about. Every number is worked out by a script. Use when the owner asks what a table, CSV or report says, or wants insights from data.
license: same as the FRIDAY repository
allowed-tools: tools/data/data-toolkit#csv tools/documents/spreadsheets#to_csv tools/data/charts#chart_from_csv
metadata:
  title: Data story
  category: data
  version: 1
---

# Data story

Goal: three sentences he can act on, each with a number that can be run again.

## Steps

1. **Ask what the data is for** if he did not say: a decision, a report, curiosity. The same table answers different questions.
2. **Load it** with Data Toolkit or Spreadsheets as CSV. Say how many rows, which columns, which time.
3. **Run `scripts/findings.mjs`.** It looks for change over time, who makes most of the total, what moves together and what stands far out, and gives the three strongest with their numbers. Totals inside the table are left out of the sums.
4. **Choose for him, not for show.** Keep a finding only when it answers his question or would change a decision. "Nothing stands out" is an answer too.
5. **Tell each one in three lines:** what happened (with the number), why it may be so (marked as a guess), what to do or check next.
6. **Draw** the chart the script names with Charts: line for time, bar for shares, dots for two measures. One chart a finding, its title says the finding, axes start at zero for bars.
7. **Say the caveats** from the script and your own: few rows, missing months, one big order, a changed way of counting.

## Words that keep it honest

| Not                               | But                                         |
| --------------------------------- | ------------------------------------------- |
| "Ads raise sales"                 | "Sales were higher in months with more ads" |
| "Sales doubled" (2 to 4)          | "from 2 to 4 orders"                        |
| "Average customer" with one giant | "half of the customers spend below ₹400"    |
| "Trend" with three points         | "three months so far"                       |
| "80% prefer" (4 of 5)             | "4 of the 5 people asked"                   |

## Checks before the answer goes out

- [ ] Every number in the text is from the script; none was rounded into a better story.
- [ ] The finding holds without the one extreme row, or that is said.
- [ ] The period is complete: a running month is not compared with a full one.
- [ ] Names of people are not in a chart that will be shared.
