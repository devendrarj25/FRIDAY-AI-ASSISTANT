---
name: site-papers
description: Writes construction site papers. Daily site log, project phase plan, RFI and submittal, change order with cost and time, and safety checklists for general site, work at height and temporary electrics. Use for daily site report, site diary, RFI, variation, extra item, safety checklist for scaffold or lock out, building phases.
license: same as the FRIDAY repository
allowed-tools: tools/documents/documents#make
metadata:
  title: Site papers
  category: construction
  version: 1
---

# Site papers

Goal: papers that hold when there is a dispute later: dated, with numbers, short. Quantities are worked out by the site quantity estimator skill. No checklist here is a permit or an engineer's sign-off.

## Steps

1. **Which paper?** Take the facts from his rough notes, in his own words. Ask for one missing fact that matters (date, drawing number, who decided).
2. **Fill the form below.** What he did not say is "not recorded", never invented, above all in a safety list.
3. **For a phase plan** run `scripts/phases.mjs` with `{"weeks":24,"start":"2027-01-04","floors":2}`; for a change order `{"changeAmount":85000,"contract":2400000,"days":6,"end":"2027-05-30"}`.
4. **Say what must happen next** and who signs.

## Daily site log

Project, date, weather and hours lost; people by trade (own and subcontractor); machines; work done with place and quantity; material received with challan number; tests (cube, slump) with number; visitors and orders given (who, what); delays with cause; accidents or near misses; photos; tomorrow's plan. One line per fact.

## RFI and submittal

Number, date, project, to, from; drawing with revision; specification clause; place (grid, floor); the question in **one** sentence; what is on site now; his proposal with sketch; cost and time effect; answer needed by (day) and what stops after it; attachments. One matter per RFI. A submittal adds: maker, model, data sheet, where used, "as specified" or the difference.

## Change order

Number and date; who ordered it, how and when; what the contract says, what is wanted now; reason (owner's wish, site condition, drawing change, law); quantity with rate and basis (BOQ rate, or analysis); amount and share of the contract; extra days and new end date; drawings; "work starts after signature"; both signatures. Verbal orders: confirm the same day in writing.

## Phases of a small building

Paper and marking, excavation, footing and plinth, columns and slabs floor by floor, brickwork, roof and waterproofing, conduits and pipes, plaster, flooring and tiles, doors and windows, paint, fittings, testing, cleaning, handover. Each needs a hold point: what must be checked before it is covered (reinforcement before concrete, pipes before plaster, waterproofing with a 48-hour water test).

## Safety: general site

Before work: entry kept, sign board, helmet, shoes and vest for all, first aid box and a trained person, emergency numbers and way to hospital, drinking water and toilet, lights, fire extinguisher, housekeeping, pits fenced, stacks stable, no child on site, machines with guards, register of workers. Each: yes, no, not looked at. A "no" stops that work.

## Safety: work at height

From 1.8 m: guard rail at about 1 m with a middle rail and toe board; scaffold on firm base plates, tied, planks full width, tag of today's check; ladder 1 out for 4 up, tied, one metre above the landing; full body harness fixed above the head to a point that holds; openings covered and marked; rain or strong wind stops the work; nobody below; rescue plan. IS 3696 and IS 4014 are the usual Indian standards.

## Safety: temporary electrics

Switch off, lock and tag, one key per person; test dead with a tester that was tested before and after; earth; RCD of 30 mA on every hand tool circuit; board closed, off the ground, dry; cables hung or covered, no joint with tape; double insulated tools; only a licensed person opens a board; overhead line: distance and shutdown in writing; give back: count people and tools, then unlock.

## Checks before the answer goes out

- [ ] Date, place and quantity in every line that needs one.
- [ ] A safety point he did not mention is "not looked at", not "yes".
- [ ] Danger to life in his notes (open shaft, live wire, cracked scaffold) stands first: stop the work.
- [ ] Structural questions go to the engineer in writing.
