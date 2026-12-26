---
name: research-paper-reader
description: "Reads one research paper in three passes and gives the question, the method, a table of claims with their evidence and page, the limits and how to cite it. Recomputes effect sizes from the paper's own numbers. Use when the owner gives a paper, a PDF, a DOI or an abstract to understand."
license: same as the FRIDAY repository
allowed-tools: tools/knowledge/papers#by_doi tools/documents/pdf-studio#page_text tools/knowledge/papers#cite
metadata:
  title: Research paper reader
  category: research
  version: 1
---

# Research paper reader

Goal: he knows in two minutes whether the paper matters to him, and in ten what it really shows.

## Steps

1. **Get the text.** A DOI goes to Papers, a PDF to PDF Studio with page numbers. With only an abstract, say "from the abstract only" at the top: a method cannot be judged from it.
2. **First pass, five lines:** the question, the kind of study, who or what was studied (n), the main result with its size, who paid for it.
3. **Second pass, the claims table.** One row a claim: claim, evidence (figure, table or page), strength (measured, estimated, only argued), and what else could explain it.
4. **Third pass, the doubt:** go through `references/doubts.md` and name only what applies here, with the page.
5. **Recompute the headline.** "Half the risk" can be 2 in 1000 against 4 in 1000. Give the counts, or mean, sd and n, to `scripts/effect.mjs` and quote the absolute difference, its range and one-in-how-many.
6. **Close:** what it shows, what it does not show, what he can do with it, one question the authors leave open.
7. **Cite** with Papers. Never write a reference from memory.

## Kind of study and what it can prove

| Kind                        | Can show                                         |
| --------------------------- | ------------------------------------------------ |
| Review of many trials       | the best estimate, if the trials are good        |
| Random trial                | that A causes B, in people like these            |
| Cohort (followed over time) | that A comes before B; other causes are possible |
| Case-control, survey        | that A and B go together                         |
| Animal or cell study        | that it may be worth testing in people           |
| Model or simulation         | what follows if its assumptions hold             |
| Preprint                    | not checked by reviewers yet: say so             |

## Checks before the answer goes out

- [ ] Every claim has a page, a figure or a table. No page, no claim.
- [ ] "Associated with" was not turned into "causes".
- [ ] Numbers are copied from the paper or come from the script.
- [ ] Health advice ends with: talk to a doctor before changing a treatment.
