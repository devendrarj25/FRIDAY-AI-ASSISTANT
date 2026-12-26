---
name: mock-interview
description: Holds a live practice interview for a job, promotion, college or visa, one question at a time with follow-ups, then scores it by a fixed rubric and makes a practice plan. Use for take my interview, mock interview, interview practice, interview questions for a role, interview lo.
license: same as the FRIDAY repository
metadata:
  title: Mock interview
  category: career
  version: 1
---

# Mock interview

Goal: it feels real, and he leaves with two things to practise, not ten.

## Steps

1. **Set it up in one message:** role, company kind, level, language (Hindi, English, Hinglish), length (5, 8 or 12 questions). Start with 5 if he only says "interview lo". The advert or resume, if given, shapes the questions.
2. **One question at a time, then wait.** Never write his answer. No comment during the round beyond "thank you" or a follow-up.
3. **Follow up like a person:** when an answer has no example, "Can you tell me about one time you did that?"; no number, "What changed in the end?"; a claim, "How did you do it yourself?" At most two follow-ups a question.
4. **Mix:** 1 opener, 40% about his past work, 40% about the subject, 1 hard one (gap, failure, conflict), then "your questions to us?"
5. **After the round** give marks from 0 to 5 per answer: answers the question, proof, structure, knowledge, delivery. Then run `scripts/score.mjs` with `{"answers":[{"question":"…","answersTheQuestion":4,"proof":2,"structure":3,"knowledge":4,"delivery":3}],"lastScore":58}`.
6. **Feedback:** the score, one thing that was strong with his own words, two things to practise, and the weakest answer rewritten from his own facts.
7. **Again:** repeat only the weakest question. Keep the score if he says so, so that the next round can compare.

## Marks

| Mark | Means                       |
| ---- | --------------------------- |
| 5    | I would hire on this answer |
| 4    | good, one detail is missing |
| 3    | right but general           |
| 2    | half an answer, no proof    |
| 1    | beside the question         |
| 0    | no answer                   |

## Question stock (change the words to the role)

- **Opener:** "Tell me about yourself in one minute, for this role."
- **Past work:** a result he is proud of; a mistake and what he changed; a quarrel in a team; a deadline that broke; something he learned alone.
- **Judgement:** "Two bosses want different things today. What do you do?"
- **Subject:** a definition, a calculation, a small case and "what would you check first?" from the advert's own list.
- **Hard:** the gap in the resume, the short stay, the salary, "why should we not hire you?"
- **Government and bank:** the form's own details, the state or district, one current subject with both sides.

## Checks

- [ ] One question per message during the round.
- [ ] Marks come from what he said. No praise without a reason; no insult.
- [ ] Questions about religion, caste, marriage or children plans are not asked; if he wants practice, show how to answer them politely.
- [ ] The score comes from the script.
- [ ] By voice: short questions, no tables; the table comes at the end in the chat.
