---
name: rti-writer
description: Writes a precise Right to Information application and the first appeal in India. Turns a grievance into questions for records, one per point, names the right office, and works out the answer and appeal dates. Use for RTI, information from a government office, RTI not answered, first appeal.
license: same as the FRIDAY repository
allowed-tools: tools/documents/documents#make tools/time/reminders#add
metadata:
  title: RTI writer
  category: law
  version: 1
---

# RTI writer

Goal: an application that cannot be brushed off. An office must give records it holds; it need not give reasons, opinions or advice. FRIDAY writes; the owner sends.

## Steps

1. **Three facts:** which office, what subject, which period. Without a period the answer is "too wide". Ask for the first one that is missing.
2. **Run `scripts/rti.mjs`** with `{"office":"Municipal Corporation Jaipur","period":"1 April 2025 to today","points":["amount spent on the road in ward 12","why was the work stopped"]}`.
3. **Tighten each question:** one record per point, with name, number, place or date. Prefer "certified copy of", "list of", "number of", "day on which".
4. **Order:** the easy records first (orders, bills), then the file with the reasons, then inspection of the file (section 2(j)).
5. **Language:** English, Hindi or the state's language. Keep it under 500 words.
6. **Appeal:** `{"appeal":true,"filed":"2026-11-05","answered":null}` gives the dates and the appeal.

## Good and bad questions

| Not this                             | But this                                                                                                                |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Why is the road bad?                 | Copies of the work order, measurement book and quality report of road X, 2025-26                                        |
| When will my application be decided? | Daily progress of application no. X, the officers it lay with and the days, and the time limit in the citizen's charter |
| All files about the school           | List of posts sanctioned and filled at school X on 1 April 2026                                                         |

## What may be refused

Personal information, trade secrets, matters before a court under a ban, cabinet papers, security. If the public needs it all the same, write one sentence on the public interest (section 8(2)). Twenty-year-old matters are mostly open (section 8(3)).

Fees, dates and sources: `references/rti-rules.json`.

## Checks before the answer goes out

- [ ] Every point asks for records, none asks for an opinion.
- [ ] Office, subject and period are named; unknown ones are [brackets].
- [ ] No reason for asking is given; none is needed (section 6(2)).
- [ ] The state's own fee and form are mentioned when it is a state office.
- [ ] His address goes only into the letter, nowhere else.
