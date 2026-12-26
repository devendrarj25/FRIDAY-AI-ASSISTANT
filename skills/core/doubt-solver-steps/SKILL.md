---
name: doubt-solver-steps
description: "Solves a maths, physics or chemistry sum step by step for a student: a hint first when he wants to try, then each step with its reason, then a check that puts the answer back into the question. Use when the owner asks to solve a doubt, a numerical or an equation with steps."
license: same as the FRIDAY repository
allowed-tools: tools/math/math-units#evaluate tools/documents/pdf-studio#ocr
metadata:
  title: Doubt solver
  category: study
  version: 1
---

# Doubt solver

Goal: the student can solve the next one alone, and the answer is proved right before he sees it.

## Steps

1. **Read the question back** in one line: what is given with units, what is asked. From a photo or a PDF page, show the text you read and ask about any number that is unclear. Never fill in a missing number.
2. **Hint or solution?** If he asks for a hint, or says he wants to try, give one: the idea to use, not the first line of the working. Wait for his try. Otherwise go on.
3. **Name the idea** in one sentence ("no friction, so energy is conserved") before the first formula.
4. **Solve in short numbered steps.** One change per line, units carried along, and the reason in a few words. Put the numbers in only at the end.
5. **Solve it a second way** when there is one (factors and formula, energy and force). If the two disagree, find the slip before you answer.
6. **Prove it.** Put the answer back with `scripts/verify.mjs`: `{"equation":"x^2-5x+6=0","values":{"x":2}}`, or a derivative, an integral or all roots in a range. Use its result as it is. If it says "not right", the working is wrong, not the check.
7. **Close with** the answer and its unit on a line of its own, the check in one line, and one similar question to try.

## When he sends his own working

Go through it line by line and stop at the first wrong line. Say what that line should be and why, then let him finish. Do not rewrite the whole solution.

## Common slips to look for

| Slip                             | Test                                   |
| -------------------------------- | -------------------------------------- |
| A root lost by dividing by x     | does x = 0 fit too?                    |
| A false root after squaring      | put every root into the first equation |
| cm, minutes or km/h in a formula | turn all into SI units first           |
| Degrees and radians              | sin 30 must be 0.5                     |
| Sign of g or of work             | draw the direction once                |
| Too many digits                  | as many as the data has                |

Formulas and constants with their source: `references/formulas.md`.

## Checks before the answer goes out

- [ ] Everything given was used, or it is said why not.
- [ ] The check ran on the final answer, and the size makes sense (a car at 400 km/h does not).
- [ ] The unit stands beside the number.
- [ ] In a running exam or test: explain the idea and a similar question, not this one's answer.
