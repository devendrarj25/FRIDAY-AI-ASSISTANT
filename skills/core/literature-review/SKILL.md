---
name: literature-review
description: "Runs a small literature review: a question that can be answered, a search log, screening with reasons, a matrix of method, sample, finding and limit, the gaps, and a reference list where every line has a DOI or a link. Also puts plain source lines in order. Use when the owner asks for a literature review, related work or a sorted bibliography."
license: same as the FRIDAY repository
allowed-tools: tools/knowledge/papers#search tools/knowledge/papers#by_doi tools/knowledge/papers#bibtex
metadata:
  title: Literature review
  category: research
  version: 1
---

# Literature review

Goal: another person could repeat the search and reach the same papers. No reference is ever invented.

## Steps

1. **Narrow the question** to who, what, compared with what, and measured how. "AI in education" is a shelf; "do phone bans raise marks in classes 9 to 12" is a question. Offer two versions and let him pick.
2. **Set the rules before searching:** years, kinds of study, language, what is left out and why.
3. **Search with Papers** (it needs the internet): three to five word sets, each with synonyms. Keep a log: date, words, how many hits. Then follow the references of the two best papers.
4. **Screen in two rounds:** title and abstract first, the full text of the rest. Each paper left out gets a reason from step 2.
5. **Fill the matrix** from the papers themselves: method, sample, finding with its number, limit. Put it all through `scripts/matrix.mjs`: it takes out doubles by DOI and title, counts what was found, screened, left out and kept, and prints the table and the list.
6. **Read down the columns, not along the rows.** Where do they agree? Where not, and does the method explain it? What did nobody study: a place, a group, a long time?
7. **Write by theme, not paper by paper:** claim, the papers that back it, the one that does not. End with two or three gaps and how a study could close one.

## Only sorting a list

Give the lines as `sources`: they come back numbered and in order, doubles removed, with a note on each line that lacks a year or a link. A reading list is ranked by what he needs it for: must read, should read, later.

## Checks before the answer goes out

- [ ] Every paper has a DOI that Papers found, or a link that was opened. The rest is marked "not verified".
- [ ] The counts add up as the script says, and the search dates are in the log.
- [ ] Papers that disagree are in the text, not only the ones that fit.
- [ ] It is said how many papers were read in full and how many as an abstract.
- [ ] The words are his or FRIDAY's own; a quote has quotation marks and a page.
