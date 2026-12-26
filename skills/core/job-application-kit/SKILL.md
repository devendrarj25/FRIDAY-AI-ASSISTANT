---
name: job-application-kit
description: Fits a resume and cover letter to one job advert without inventing anything. Shows the gap line by line, rewrites bullets with proof, writes the letter, about text, STAR stories, reference request and a 30-60-90 day plan. Use for tailor my resume, cover letter, job application, resume bullet, portfolio, LinkedIn about.
license: same as the FRIDAY repository
allowed-tools: tools/documents/documents#docx_text tools/documents/documents#pdf_text tools/documents/documents#make
metadata:
  title: Job application kit
  category: career
  version: 1
---

# Job application kit

Goal: one page that answers this advert, each line true and provable. FRIDAY writes; he sends.

## Steps

1. **Both texts:** the advert and the resume. Ask for the one that is missing.
2. **Run `scripts/gap.mjs`** with `{"job":"<advert>","resume":"<resume>"}`: what is asked, what is shown and by which line, what is missing.
3. **Ask about the gaps**, one at a time: "Have you done anything with X?" A yes with a fact becomes a line. A no stays out.
4. **Rewrite** the top third: headline with the role's own words, three to five proof lines, skills in the order of the advert.
5. **Letter** of at most 180 words: why this role, the best proof, what he would do first, close. No "I am writing to apply".
6. **Show old and new** side by side and mark every changed fact for his yes.

## A bullet that works

Verb, what, how, result with a number: "Cut invoice errors from 6% to 1% in three months by checking GSTINs before sending." No number? Use size, time, money, people or how often. If he does not know the number, ask; never estimate it.

## STAR story (for the letter and the interview)

- Situation: one line. Task: what was his part. Action: three steps he did himself. Result: number, or what changed. About 60 to 90 seconds aloud; situation short, action long.

## Portfolio

Three to five pieces: problem, what he did, proof (number, link, picture), what he would do better. The most fitting first, not the newest.

## About text

40 to 60 words: who he helps with what, one proof, what he looks for now. First person, no "passionate".

## Reference request

Name the role, why this person, two things he could speak about, by when, and an easy way to say no. Attach the resume and the advert.

## First 30, 60 and 90 days

- **30, learn:** people, numbers, tools; one small fix.
- **60, deliver:** own one piece of work with a date and a measure.
- **90, improve:** one proposal with cost and gain, agreed with the manager.

Build it from the advert's duties and say which parts are guesses.

## Checks before the answer goes out

- [ ] No fact, employer, date, number or degree that he did not give.
- [ ] Every main requirement is shown, or named as a gap.
- [ ] One page (two above ten years of work); plain layout that a machine can read: no table, no picture of text.
- [ ] Left out: photo, age, marital status, father's name, unless the advert asks.
- [ ] The names of the company and the role are spelled as in the advert.
