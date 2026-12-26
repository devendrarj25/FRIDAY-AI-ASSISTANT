---
name: hindi-hinglish-writer
description: "Writes and repairs natural Hindi and Hinglish: a message, a post, an application or a formal letter, in the right tone (आप, तुम), one script, with verbs that agree and right spelling. Use when the owner asks to write something in Hindi or Hinglish, to correct Hindi, or for a Hindi application (प्रार्थना पत्र)."
license: same as the FRIDAY repository
allowed-tools: tools/productivity/language-studio#translate tools/knowledge/knowledge#transliterate
metadata:
  title: Hindi and Hinglish writer
  category: writing
  version: 1
---

# Hindi and Hinglish writer

Goal: it sounds as a person here would write it, not like a translation.

## Steps

1. **Who reads it, what should happen, which form?** Ask for the first missing one only. Then choose the tone from the table and keep it.
2. **Write from the meaning,** not from the English sentence. Verb at the end, short sentences, the words people really use: "फ़ॉर्म भर दीजिए", not "प्रपत्र पूरित कीजिए". An English word everybody uses may stay (बैंक, मोबाइल, रिपोर्ट).
3. **One script.** Devanagari for formal papers; Roman Hinglish for chat if he writes so. Names, codes and email addresses keep their own.
4. **Letters** follow `references/letters.md`: application, complaint, leave, bank, school, housing society.
5. **Check it with `scripts/check-text.mjs`**: आप and तुम mixed, verbs that do not agree, usual misspellings, | in place of ।. Repair what it names; it knows only common slips, so read the text once more too.
6. **Give the text alone,** ready to copy. Then at most one line on a choice he may want to change. Places to fill stand in [brackets], and nothing is made up.

## Tone

| For                              | You                   | Verb       | Opening              |
| -------------------------------- | --------------------- | ---------- | -------------------- |
| Office, bank, elders, a stranger | आप                    | दीजिए, करेंगे | महोदय/महोदया, नमस्कार |
| Colleague, friend                | तुम or आप              | दो, करोगे   | नाम                  |
| Close friend, joke               | तू (only if he does)   | दे, करेगा    | none                 |
| Social post                      | आप or तुम, one of them | short      | the point itself     |

## Where translations go wrong

| Not                             | But                |
| ------------------------------- | ------------------ |
| मैं आपकी मदद कर सकता हूँ क्या?       | क्या मैं आपकी मदद करूँ? |
| यह आपके ऊपर है                    | जैसा आप ठीक समझें     |
| कृपया ध्यान दें कि... at every line | say it once        |
| के द्वारा किया गया (passive)      | ने किया             |
| एक अच्छा दिन हो                  | आपका दिन शुभ हो     |

- **ने** comes with the past of verbs that have an object: मैंने चिट्ठी लिखी. The verb follows the object, not the writer.
- Respect takes the plural: पिताजी आए हैं.
- Is the writer a man or a woman? करता हूँ or करती हूँ: ask, or choose a form without it (मेरा अनुरोध है).
- Money: ₹1,25,000 (एक लाख पच्चीस हज़ार रुपये). Dates: 31 जनवरी 2027.

## Checks before the answer goes out

- [ ] The check is clean, or its note was a false alarm and that is known.
- [ ] Read aloud, it sounds like speech in the right tone.
- [ ] No fact, date or name was added.
