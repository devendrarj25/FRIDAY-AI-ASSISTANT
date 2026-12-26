---
name: capital-gains-india
description: Works out Indian capital gains from a broker CSV or one property sale. Matches shares and equity funds first in first out, splits short-term and long-term by the rules of the day of sale, applies the yearly free amount, and compares 12.5 percent with indexation for property. Use when the owner asks about capital gains, LTCG, STCG, tax on sold shares, funds, flat or plot.
license: same as the FRIDAY repository
allowed-tools: tools/documents/spreadsheets#read tools/documents/documents#csv_preview
metadata:
  title: Capital gains India
  category: finance
  version: 1
---

# Capital gains India

Goal: one table that can be checked line by line, with the tax per year. This is arithmetic for the tax return. It is no advice to buy or sell, and FRIDAY places no order.

## Steps

1. **Ask what was sold:** listed shares or equity funds, debt funds, property, gold, unlisted shares or crypto. The script covers the first and property; for the others say the rule from the table and stop.
2. **Get the rows.** A tradebook CSV from the broker is best. Without one, rows like `2024-05-10, INFY, buy, 10, 1450` work. For property: both prices, both dates, brokerage, improvement cost.
3. **Run `scripts/gains.mjs`** with `{"trades":"<the CSV text>"}`, or `{"kind":"property","buyPrice":2500000,"buyDate":"2010-06-10","sellPrice":9000000,"sellDate":"2026-05-03","costs":90000}`.
4. **Tie the totals.** `check.matchedValue` must equal the sale value in the CSV minus `soldWithoutPurchase`. If a sale has no purchase, ask for the older tradebook: bonus, split, transfer or IPO shares are the usual reason.
5. **Show** per year: short-term, long-term, free amount used, tax, then the sales table. Name the year and the day the rates were checked.

## Rules by asset

| Sold                                                           | Long-term after | Short-term                         | Long-term                                                                                    |
| -------------------------------------------------------------- | --------------- | ---------------------------------- | -------------------------------------------------------------------------------------------- |
| Listed shares, equity funds (STT paid), sold from 23 July 2024 | 12 months       | 20%                                | 12.5% above ₹1.25 lakh a year                                                                |
| Same, sold before 23 July 2024                                 | 12 months       | 15%                                | 10% above the free amount                                                                    |
| House, flat, land                                              | 24 months       | slab rate                          | 12.5%; or 20% with indexation if bought before 23 July 2024 by a resident, whichever is less |
| Debt fund bought from April 2023                               | never           | slab rate                          | slab rate                                                                                    |
| Gold, unlisted shares                                          | 24 months       | slab rate                          | 12.5%                                                                                        |
| Crypto                                                         | never           | 30% on every gain, no loss set off | 30%                                                                                          |

Dates, rates, the cost inflation index and their sources: `references/gains-rules.json`.

## Losses

- A short-term loss is set off against short-term and long-term gains; a long-term loss only against long-term gains.
- What is left can be carried forward eight years, only if the return was filed by the due date.

## Checks before the answer goes out

- [ ] Gains tie to the CSV; rows that could not be read are counted and named.
- [ ] Corporate actions (bonus, split, merger) were asked about when a sale has no purchase.
- [ ] Lots bought before 1 February 2018 are marked, because their cost may be the price of 31 January 2018.
- [ ] Cess of 4% and surcharge are named, not hidden.
- [ ] Saving routes (section 54, 54EC, 54F) are named with "check the time limit", never promised.
