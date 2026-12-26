---
name: presentation-builder
description: "Builds a PowerPoint deck from a goal and an audience: the story first, one claim a slide with its proof, what to say, a check of length and room, then the file through Slides Studio. Use when the owner asks to make a PPT, a deck, a pitch or slides from notes."
license: same as the FRIDAY repository
allowed-tools: tools/documents/slides-studio#make_deck tools/documents/slides-studio#read_deck tools/data/charts#chart
metadata:
  title: Presentation builder
  category: work
  version: 1
---

# Presentation builder

Goal: the room decides or remembers one thing. A deck is not a document.

## Steps

1. **Ask what is missing, one question at a time:** who sits there, what should they do afterwards, how many minutes. Say his goal back as one sentence: "After this, the bank approves the loan."
2. **Write the story as titles only,** six to twelve. Each title is a full claim ("Two suppliers cause 80% of delays"), never a label ("Results"). Read alone, the titles must tell the whole story. Shapes to start from: `references/stories.md`.
3. **Show the titles and wait for his yes.** Changing twelve lines is cheap, changing a deck is not.
4. **One proof a slide:** a number, a chart, a picture, a customer's sentence. Everything else goes into the notes. A number without a source is marked and asked about.
5. **Write the notes** as he would speak, then run `scripts/check-outline.mjs` with the minutes. Fix what it names: too many points, titles that are too long, a talk that runs over.
6. **Make the file** with Slides Studio (`make_deck`), charts with Charts. It writes a file, so it asks him first. Then read it back with `read_deck` and compare it with the outline.
7. **Prepare him:** the first two sentences by heart, the three hardest questions with short answers, and what to drop if the time is cut in half.

## Rules for a slide

- One idea, at most five short points, at most about 45 words.
- One chart answers one question; the title says the answer, and the bar that matters has the accent colour.
- Text can be read from the last row: if it does not fit, split the slide.
- Hindi and English do not change inside one sentence, except names.
- The last slide is the ask or the next step, not "Thank you".

## Checks before the answer goes out

- [ ] The check script says ready, or he accepted what it named.
- [ ] Every number has a source in the notes.
- [ ] Nothing in it was invented: customers, logos, growth.
- [ ] The file was opened and read back, and its folder is named.
