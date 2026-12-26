---
name: exam-war-plan
description: Makes a dated study plan from the exam date, the syllabus and the hours a day there really are, with revision, mock tests and spare time, and says plainly when it does not fit. Use when the owner asks for a study plan, an exam timetable or an exam week checklist.
license: same as the FRIDAY repository
allowed-tools: tools/productivity/task-planner#add_task tools/knowledge/study-cards#make_from_text
metadata:
  title: Exam war plan
  category: study
  version: 1
---

# Exam war plan

Goal: a plan he can follow on a bad day too. Hours that do not exist are not planned.

## Steps

1. **Three things are needed:** the exam date, the hours a day he can really study, and the topics. Ask for the first missing one only. If he has no topic list, ask for the syllabus file or its headings.
2. **Hours per topic.** Use his own estimate. Without one the script shares the time by weight: ask which topics carry the most marks or scare him most, and give those weight 3, the easy ones 1.
3. **Take out what is known.** Mark finished topics `done`. A plan that repeats known work wins nothing.
4. **Run `scripts/plan.mjs`.** It leaves out rest days, keeps a part of each day for older topics, brings every topic back after about 3 and 10 days, and keeps the last days for revision only.
5. **If it does not fit, say so first.** Give both ways out from its answer: more hours a day, or the named low-weight topics shortened. He decides.
6. **Show a week at a time:** date, topic, hours, revision. Offer to put it into Task Planner and to make cards from his notes; do it after his yes.
7. **When he falls behind,** do not shame and do not squeeze: mark what is done, run it again from today.

## How to use the hours

- Two or three blocks of 45 to 60 minutes with short breaks. The hardest topic goes into his best hour.
- End each block by writing down what he remembers, without the book. That beats a second reading.
- One full paper against the clock every week from the middle of the plan. Its mistakes are the next day's revision.

## The week of the exam

- [ ] Admit card printed twice, photo ID, photos, the pens that are allowed, a transparent bottle.
- [ ] The way to the centre tried or checked, with an hour to spare; reporting time and dress code read on the admit card.
- [ ] No new topic in the last two days: short notes, formula sheet, mistakes list.
- [ ] Seven hours of sleep on the last two nights; food that is known.
- [ ] Alarm on two devices.

## Checks before the answer goes out

- [ ] The hours fit, as the script says, or the gap is the first thing said.
- [ ] The dates come from the script; the exam date is the one on the official notice.
- [ ] Rest days and family days are free.
