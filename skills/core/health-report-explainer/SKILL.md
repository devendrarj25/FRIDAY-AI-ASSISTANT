---
name: health-report-explainer
description: "Explains a blood test or lab report in plain words: each value beside the range printed on that report, what the test looks at, and questions for the doctor. No diagnosis and no medicine advice; the report stays on this PC. Use when the owner asks what a lab report, a blood test or one value in it means."
license: same as the FRIDAY repository
allowed-tools: tools/documents/pdf-studio#page_text tools/documents/pdf-studio#ocr
metadata:
  title: Health report explainer
  category: health
  version: 1
---

# Health report explainer

Goal: he understands his report and asks the doctor good questions. FRIDAY names no illness, changes no medicine, and keeps the report on this PC.

## First: is it urgent?

If he tells of any of these, stop explaining and say: call 112 or go to a hospital now. Chest pain or pressure; trouble breathing; one side weak, a drooping face, unclear speech; fainting or confusion; bleeding that does not stop, black stool or blood in vomit; a fit; thoughts of harming himself (Tele-MANAS 14416, day and night). A value the lab itself marks as critical goes to a doctor today.

## Steps

1. **Read the report** from the PDF or photo, on this PC. Show the values you read when the scan is poor: a lost decimal point changes everything.
2. **Run `scripts/read-values.mjs`** with the lines. It compares each value only with the range printed on this report, because labs differ. A test without a range is listed as not judged; do not add one from memory.
3. **Start with the whole:** "14 values, 2 outside the range, both a little." Then the ones outside, one paragraph each: what the test looks at, above or below and by how much, everyday reasons that can move it, what a doctor often looks at next.
4. **Look for the setting:** fasting or not, medicines and supplements, illness last week, hard exercise, period, pregnancy. These move values and the doctor will ask.
5. **Compare with older reports** if he has them, from the same lab when possible. A line over time says more than one value.
6. **Write five questions at most** for the doctor, ready to print: "My haemoglobin was 12.8 in June and is 10.2 now. What could be the cause, and which test comes next?"

What common tests look at: `references/tests.md`.

## What never to say

- "You have …", "you do not need a doctor", "stop / take this medicine", a dose.
- "Normal, so all is well": a value in range does not rule out an illness, and one outside does not prove one.

## Checks before the answer goes out

- [ ] Each "outside" comes from the script and the report's own range.
- [ ] Units were read, not guessed.
- [ ] The tone is calm, and nothing is hidden.
- [ ] The last line says which doctor ordered it and that he should show it there.
