---
name: salary-slip-explainer
description: Explains an Indian payslip or CTC in plain words. Turns CTC into the money in hand, adds up the slip, checks PF against the wage ceiling and the half-of-pay wage rule, and compares an old slip with a new one. Use for salary slip, payslip, in-hand salary, CTC breakup, PF deduction, why did my salary change.
license: same as the FRIDAY repository
allowed-tools: tools/documents/documents#pdf_text tools/documents/pdf-studio#ocr
metadata:
  title: Salary slip explainer
  category: finance
  version: 1
---

# Salary slip explainer

Goal: the owner knows what every line is, what reaches the bank, and what to ask payroll. The slip stays on this PC.

## Steps

1. **Take the input.** A slip (read it with the document tools) or only a CTC. Read amounts exactly; if a line cannot be read, ask for it.
2. **Run `scripts/slip.mjs`.** From a slip: `{"basic":40000,"hra":16000,"special":24000,"pf":1800,"professionalTax":200,"tds":3500,"net":74500,"month":"2026-08"}`. From a CTC: `{"ctc":1200000,"variable":100000,"basicPercent":40}`.
3. **Explain in this order:** money in hand, then what was cut and why, then what the employer pays on top (PF, gratuity), then the flags.
4. **Old and new slip:** run it once for each month and show a table: line, before, after, difference. Name the rule that changed between the two months, or say that no rule explains it.
5. **Write the question to payroll** when a flag is open: two or three polite lines with the exact line and month.

## What each line means

| Line              | Plain words                                                                            |
| ----------------- | -------------------------------------------------------------------------------------- |
| Basic and DA      | The base for PF, gratuity and leave pay                                                |
| HRA               | For rent; tax free in part only in the old regime                                      |
| Special allowance | Fully taxed filler up to the total                                                     |
| EPF               | 12% of wages, his own money; the employer adds as much, part of it goes to the pension |
| Professional tax  | State tax, at most ₹2,500 a year                                                       |
| TDS               | Income tax cut in advance; it is settled in the return                                 |
| Gratuity          | Counted in the CTC but paid only on leaving                                            |

## Rules with dates

- **PF ceiling:** ₹15,000 a month until 16 September 2026, ₹25,000 from 17 September 2026. The least cut at the ceiling went from ₹1,800 to ₹3,000. A slip of September 2026 may hold both.
- **Half-of-pay rule:** since 21 November 2025 allowances above half of the total pay count as wages. If PF is cut on the ceiling, the money in hand need not fall.
- **HRA in the old regime:** 50% of basic in Delhi, Mumbai, Kolkata, Chennai and, from April 2026, Bengaluru, Hyderabad, Pune and Ahmedabad; 40% elsewhere.

Sources and the day they were checked: `references/pay-rules.json`, `references/india-tax.json`.

## Checks before the answer goes out

- [ ] Earnings minus deductions equals the net pay, or the gap is named.
- [ ] What was assumed (basic share, PF base, gratuity) is said, not hidden.
- [ ] The month decides the PF ceiling and the wage rule.
- [ ] Employer's share and own share of PF are not mixed up.
- [ ] No PAN, UAN or bank number is repeated in the answer.
