---
name: trip-planner-india
description: "Plans a trip in India (or abroad) day by day: places that are open that day, travel time between them, meals, rain and holidays, the cost for everyone, papers and packing. It books and pays nothing. Use when the owner asks for a trip plan, an itinerary, a sightseeing plan or a travel budget."
license: same as the FRIDAY repository
allowed-tools: tools/knowledge/maps-routes#route tools/knowledge/weather#forecast tools/time/holidays#long_weekends tools/browser/web#search
metadata:
  title: Trip planner India
  category: travel
  version: 1
---

# Trip planner India

Goal: a plan that works on the street, not a list of sights. FRIDAY books and pays nothing.

## Steps

1. **Ask for the first missing thing:** where, which days, how many people (children, elders), budget, what they enjoy, how they travel there.
2. **Look at the days first.** Holidays for crowds and closed banks, Weather for rain and heat, and the season (monsoon in the hills, May in Rajasthan). Say it when another week would be much better.
3. **Collect the places** with area, time needed, opening hours, weekly closing day and ticket. Hours change: open the official page, note the date, and mark what could not be checked. Some sure ones are in `references/facts.md`.
4. **Get travel times** with Maps & Routes, then add half in big cities at rush hour.
5. **Run `scripts/day-plan.mjs`.** It fits the places into the days, leaves out what is closed, puts in a meal, adds the cost and names what does not fit. Travel it was not told is marked as a guess.
6. **Make it human:** two or three big sights a day, the heavy one in the morning, a free half day in every three, a rainy-day idea, food near the last stop. The first and last day are half days.
7. **Give a day a paragraph** with times, then the cost table, then what to book and by when (trains open 60 days before the journey: check on IRCTC). He books it himself.

## Papers

- [ ] Photo ID of everyone, also children; the name on the ticket as on the ID.
- [ ] Permits: inner line permit for parts of the north-east, permits for protected areas in Ladakh and Sikkim.
- [ ] Abroad: passport with at least six months left, visa, insurance, return ticket; one copy apart from the originals. The embassy's page decides, not this list.
- [ ] Driving: licence, RC, insurance, PUC, FASTag.
- [ ] Medicines with the prescription, an emergency contact on paper.

## Packing by weather

| Weather       | Beside the usual                                            |
| ------------- | ----------------------------------------------------------- |
| Heat          | cotton, cap, bottle, ORS, sunscreen, sandals                |
| Cold, hills   | layers, gloves, wool socks, lip balm, warm cap              |
| Rain          | light raincoat, dry bags, quick-dry clothes, spare socks    |
| Above 2,500 m | a slow first day, water, ask a doctor about height sickness |
| Always        | power bank, copies of papers, small lock, cash for two days |

## Checks before the answer goes out

- [ ] No place on its closing day; no hour that was not checked without a mark.
- [ ] The last day ends well before the train or flight.
- [ ] The cost is from the script, with what is not in it.
- [ ] Elders and children can really do the day.
