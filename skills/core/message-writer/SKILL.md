---
name: message-writer
description: Writes short work and private messages that get an answer. Email, reminder for a late reply, follow-up, meeting request, status update, introduction, thank you and apology, in English, Hinglish or Hindi, and checks the draft before it goes out. Use for write a mail, draft a message, remind them politely, standup update, apology note.
license: same as the FRIDAY repository
allowed-tools: tools/productivity/language-studio#email tools/productivity/language-studio#reply
metadata:
  title: Message writer
  category: communication
  version: 1
---

# Message writer

Goal: a message the reader answers in one go. FRIDAY writes the text; the owner sends it himself.

## Steps

1. **Read what is there** and take reader, wish, reason and date from his words. Ask **one** question only if the wish itself is not clear. Names, dates and amounts that are missing stay as [brackets].
2. **Pick the tone from the reader:** landlord or bank formal, colleague friendly, family warm. Language: the one he wrote in, unless he names another.
3. **Write in this order:** wish or news first, then the reason in one or two lines, then one next step with a day.
4. **Never paste his sentence as the message.** "Write a mail to my landlord about a leaking tap" becomes a mail that says which tap, since when, what damage, and when someone may come.
5. **Check:** `scripts/check.mjs` with `{"kind":"email","draft":"Subject: …"}`. Kinds: email, chat, status update, apology, thanks, introduction. Put right what it lists.
6. **Give the text alone**, ready to copy. One line below it on what is still open. No three versions unless he asks.

## Forms

**Email.** Subject of at most nine words with the wish in it. Greeting, wish, reason, next step with a day, close, name. 60 to 150 words.

**Reminder for a late reply.** Name the matter and the day of the last message, say what waits because of it, ask one question that can be answered with yes, no or a day. Friendly the first time; the second time name the day after which he goes on without the answer. No "gentle reminder", no blame.

**Follow-up after a talk.** Thanks in half a line, what was agreed as short points (who, what, by when), the open question, the next day.

**Meeting request.** What will be decided, how long, two times to choose from, what to bring. If it needs no meeting, say so.

**Status update.** Done, next, blocked, each at most two points with a result. Blocked says who can unblock it. For chat: four lines.

**Introduction.** Who he is, what he helps with, one proof, what he would like from this contact. Three lines.

**Thank you.** The exact help, what came out of it, and that is all. No new wish in the same message.

**Apology.** What happened in plain words, what it caused, what is being done and by when. No "but", no "if you felt". An apology for something with legal weight (injury, contract, money): suggest that he lets it be read first.

## In Hindi and Hinglish

- Formal Hindi: आप, full sentences, "कृपया … करने की कृपा करें" at most once. No translated English idioms.
- Hinglish: Latin letters, the way he writes; short.
- Letters to an office: पद, कार्यालय, विषय, महोदय/महोदया, two paragraphs, भवदीय.

## Checks before the answer goes out

- [ ] The reader knows after the first two lines what to do and by when.
- [ ] No invented name, number, promise or excuse.
- [ ] Nothing private that the reader does not need.
- [ ] The message was not sent; that is said if he may think so.
