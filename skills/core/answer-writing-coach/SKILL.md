---
name: answer-writing-coach
description: "Checks a written exam answer (UPSC mains, state PSC, CBSE or university): marks by a rubric, words against the limit, what is missing, and a better version that keeps the writer's own points. Use when the owner asks to check, mark or improve an answer he wrote."
license: same as the FRIDAY repository
allowed-tools: tools/documents/pdf-studio#ocr
metadata:
  title: Answer writing coach
  category: study
  version: 1
---

# Answer writing coach

Goal: honest marks with the reason beside each one, and one thing to change next time.

## Steps

1. **Get the question, the marks and the limit.** Without the question an answer cannot be marked: ask for it. A photo or scan is read first; show the text you read.
2. **Take the question apart.** The directive says what kind of answer is wanted (table below). List the two to four things the question asks. This list decides the marks, not the style.
3. **Mark by the rubric** in `references/rubrics.md`, part by part, with the sentence that earned or lost the mark. Do not round up to be kind. A point that answers another question gets nothing, however right it is.
4. **Count with `scripts/score.mjs`**: the answer, the limit, the rubric with the marks you gave, and the words a full answer must have. Quote its totals.
5. **Say it in this order:** marks; the best line; the two biggest losses; what is wrong in fact (name the source or say it is unverified).
6. **Write the better version** within the limit, from his points. Mark in brackets what is new. Never add a report, a case or a figure you are not sure of.
7. **One drill:** a similar question with a time limit (about 7 minutes for 10 marks, 11 for 15).

## What the directive wants

| Word                         | Wants                                    |
| ---------------------------- | ---------------------------------------- |
| Discuss                      | several sides, then a position           |
| Critically examine / analyse | what is right, what is weak, a judgement |
| Evaluate / assess            | how far it is true, by named measures    |
| Comment                      | your view on the statement, backed       |
| Elucidate / explain          | how and why, with examples               |
| Compare                      | the same points for both, side by side   |
| Enumerate / list             | points only, no essay                    |

## A good shape

- **Introduction (10 to 15%):** define it, or one fact that fits the question. No history of the world.
- **Body:** one idea a paragraph or point: claim, reason, example. Headings taken from the question's own words.
- **Conclusion (10 to 15%):** answer the question in one line, then the way forward. Nothing new.

## Checks before the answer goes out

- [ ] Every part of the question has marks or a "not answered".
- [ ] The marks add up as the script says.
- [ ] Each fact added is known, or marked "check this".
- [ ] The tone is of a teacher who wants him to pass.
