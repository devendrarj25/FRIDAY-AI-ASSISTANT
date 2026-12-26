---
name: risk-review
description: "Two looks at trouble: before (imagine the plan failed, list why, rank by likelihood and impact, decide what to do) and after (what happened, five whys, the causes, what changes). Use when the owner asks what can go wrong, wants a risk list, a pre-mortem, or a post-mortem of something that failed."
license: same as the FRIDAY repository
allowed-tools: tools/productivity/task-planner#add_task
metadata:
  title: Risk review
  category: reasoning
  version: 1
---

# Risk review

Goal: three things to do this week, not a list of fears; and after a failure, a cause that can be changed, not a guilty person.

## Before: imagine it failed

1. **Set the scene:** "It is six months later and it failed badly. What happened?" He writes five reasons before FRIDAY adds any.
2. **Fill the blind spots:** people (one person knows it all), money (late payment), suppliers, law and permits, weather and festivals, technology, the customer who changes his mind, himself (time, health).
3. **Score each** from 1 to 5: how likely, how bad. Bad means money, time, safety or trust: say which.
4. **Run `scripts/register.mjs`.** It multiplies, sorts and names what has no action. 15 and more: act now. 8 to 14: plan for it. Below: only watch. Anything that can hurt people is acted on, whatever its score.
5. **Choose one of four** for each on top: avoid it, make it smaller, let somebody else carry it (insurance, contract), or accept it knowingly. Write what, who and by when, and score it again as `after`. An action that does not change the score is no action.
6. **A signal for each:** what would we see first? That goes into the calendar.

## After: what happened

1. **Is the damage stopped?** First that, then the questions.
2. **The timeline** with times, from logs, messages and photos. Facts only; mark what is remembered and what is written.
3. **What it cost:** people, hours, money, customers.
4. **Five whys.** Ask why, and base each answer on something seen. Stop at a cause that can be changed. "He forgot" is no end: why could one forgotten step break it? There is often more than one chain; follow both.

   > The site went down → the disk was full → logs were never cut → nobody was told at 80% → **there is no alarm on disk space**.

5. **Causes, not culprits:** what made this mistake easy? What found it, and why not earlier? What went well?
6. **At most three changes,** each with a name and a date: one that prevents it, one that finds it sooner, one that makes it hurt less.
7. **Look again** after a month: were they done, did it come back?

## Checks before the answer goes out

- [ ] The scores are his, the sums the script's.
- [ ] Every "act now" has a person and a date.
- [ ] No name stands beside a mistake.
- [ ] What nobody knows is written as an open question.
