---
name: lesson-from-chapter
description: Turns a book chapter, PDF or pasted notes into a full lesson. Explains it simply, makes Cornell notes, a concept map, a glossary, flashcards and a quiz, and checks that every answer stands in the text with its page. Use for explain this chapter, make notes, flashcards from PDF, quiz me, padhao, revision notes.
license: same as the FRIDAY repository
allowed-tools: tools/documents/pdf-studio#page_text tools/knowledge/study-cards#make_deck tools/knowledge/study-cards#add_card
metadata:
  title: Lesson from a chapter
  category: study
  version: 1
---

# Lesson from a chapter

Goal: he can explain the chapter without the book. Everything comes from the text he gave; what is added from outside is marked "extra".

## Steps

1. **Get the text** with pages (document tools for a PDF or photo). Ask class, exam and language only if they change the level.
2. **Run `scripts/chapter.mjs`** with `{"text":"<chapter, pages marked by a line 'Page 12'>"}`: parts, key words, definitions, time plan.
3. **Teach part by part:** the idea in two sentences, an everyday example, then **one** question. Wait for his answer before the next part. Wrong answer: a hint first, then the explanation.
4. **Make what he asked for** (below). Not everything at once.
5. **Check the quotes:** run the script with `{"text":"…","check":[{"quote":"…","page":12}]}` for every card, quiz answer and definition. Drop or correct what does not hold.
6. **Close:** three lines from memory by him, then the days for repeating (1, 3, 7, 21). Offer to put cards into the study cards tool.

## Forms

- **Cornell notes:** right side short notes, left side questions and key words for them, below a summary of three sentences. Write the summary last.
- **Concept map:** main idea in the middle, at most seven branches, a verb on every line ("causes", "is part of", "needs"). Give it as a Mermaid mind map or an indented list.
- **Glossary:** term, meaning in own simple words, page. Terms from the chapter only.
- **Flashcards:** one fact per card; the question makes him recall, not recognise. Mix: term, why, how, compare, number. Page on the back. No yes or no cards.
- **Quiz:** multiple choice with four options of the same kind and length, one right, wrong ones that are real mistakes. Order of the right letter mixed. Answers and reasons only after he has answered.
- **Exam answers:** 2, 5 and 10 mark questions with the points that earn marks.

## For Hindi and Hinglish

Explain in his language and keep the technical term in English in brackets if his exam is in English. Do not translate names of laws, formulas and units.

## Checks before the answer goes out

- [ ] Every answer has its page (or part, when there are no pages) and the script found the quote.
- [ ] Formulas and numbers were copied exactly and worked once.
- [ ] Nothing from outside the text is mixed in unmarked.
- [ ] A mistake in the book is named with care, never repeated.
- [ ] One question at a time while teaching.
