---
name: rent-agreement-review
description: Reviews an Indian rent or leave and licence agreement before signing. Checks fifteen points such as deposit, lock-in, notice, rent rise and repairs, quotes each clause, names what is missing and drafts the change to ask for. Use for rent agreement check, kiraya agreement, lease review, deposit, lock-in, questions before renting.
license: same as the FRIDAY repository
allowed-tools: tools/documents/documents#pdf_text tools/documents/documents#docx_text
metadata:
  title: Rent agreement review
  category: law
  version: 1
---

# Rent agreement review

Goal: a red and amber table with quotes, and three sentences he can send to the owner or broker. This is a reading aid, not legal advice.

## Steps

1. **Whose side?** Tenant or owner. The same clause is red for one and fine for the other. The script reads for the tenant.
2. **Run `scripts/review.mjs`** with `{"agreement":"<text>"}`. Every point comes back as red, look, missing or not said, with a quote and its line or page.
3. **Read each quote** before repeating the verdict: the script finds words, he signs meaning.
4. **Table:** point, what it says (quote), why it matters, what to ask for. Red first, then missing.
5. **Write the message** to the owner: friendly, at most five wishes, each with the new sentence for the agreement.
6. **Only numbers?** `{"rent":22000,"depositMonths":3,"months":11,"risePercent":8,"brokerage":22000}` gives the money to move in and over the term.

## Questions before renting

- Is he the owner? Ask for the electricity bill or the share certificate, and see the ID.
- What is in the rent: maintenance, parking, water, gas?
- When does the deposit come back, and what was cut from the last tenant?
- May I leave after x months, and what does it cost?
- Who repairs the AC, geyser and plumbing?
- Guests, pets, food, working from home, a company registered here?
- Police verification and registration: who does it, who pays?

## Sentences to ask for

- "The deposit is refunded in full on the day the keys are handed over, less unpaid rent and proven damage beyond normal use, with bills."
- "Either side may end this agreement with one month's written notice after the first three months."
- "The licensor may enter with 24 hours' notice, except in an emergency."
- "Repairs above ₹1,000 that are not the tenant's fault are done by the owner within seven days; after that the tenant may have them done and take the cost off the rent."

Deposit limits, registration and tax with dates: `references/tenancy.md`.

## Checks before the answer goes out

- [ ] Every verdict has a quote; a point that was not found is "not in this text".
- [ ] State law was named as differing by state; no invented rule.
- [ ] The viral "new rent rules" are not repeated as law.
- [ ] Large sums, a dispute or an eviction: a local advocate should read it.
