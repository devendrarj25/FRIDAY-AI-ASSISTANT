// Reads a Hindi or Hinglish text once more: one way of saying "you", verbs that agree, one script, usual misspellings.
// {"text":"आप कब आओगे | कृप्या बताएं","wants":"aap"}
import { pasted } from "./pasted.mjs";
import { given as read, say, stop } from "./words.mjs";
const given = read();
const text = String(given.text || pasted(given.prompt)).trim();
if (!text) stop("There is no text to check yet: write it first.");
const L = "[\\p{L}\\p{M}\\p{N}]";
const word = (list) => new RegExp(`(?<!${L})(?:${list})(?!${L})`, "giu");
const all = (re) => [...text.matchAll(re)].map((match) => match[0]);
const YOU = {
  tu: word("तू|तेरा|तेरी|तेरे|तुझे|तुझसे|तुझको|tu|tera|teri|tere|tujhe|tujhse"),
  tum: word(
    "तुम|तुम्हारा|तुम्हारी|तुम्हारे|तुम्हें|तुमसे|तुमको|तुमने|tum|tumhara|tumhari|tumhare|tumhe|tumhein|tumse|tumko|tumne",
  ),
  aap: word("आप|आपका|आपकी|आपके|आपको|आपसे|आपने|aap|aapka|aapki|aapke|aapko|aapse|aapne"),
};
const notes = [];
const used = Object.fromEntries(Object.entries(YOU).map(([form, re]) => [form, all(re).length]));
const forms = Object.keys(used).filter((form) => used[form]);
if (forms.length > 1)
  notes.push(
    `It says “you” in ${forms.length} ways (${forms.map((form) => `${form} ${used[form]}×`).join(", ")}): keep one.`,
  );
if (given.wants && forms.some((form) => form !== given.wants))
  notes.push(
    `You asked for “${given.wants}”, but it also says ${forms.filter((form) => form !== given.wants).join(" and ")}.`,
  );

const near = `(?:\\s+(?!(?:तुम|tum)(?!${L}))[^\\s।.!?|]+){0,6}?\\s+`;
const AGREE = [
  [
    `(?<!${L})(?:आप|aap)${near}(?:आओगे|करोगे|जाओगे|दोगे|लोगे|बताओगे|aaoge|karoge|jaoge|doge|loge|bataoge)(?!${L})`,
    "with आप the verb is आएँगे, करेंगे (aayenge, karenge)",
  ],
  [
    `(?<!${L})(?:आप|aap)${near}(?:करो|आओ|जाओ|बताओ|दो|karo|aao|jao|batao|do)(?!${L})(?!\\s*(?:बजे|दिन|baje|din))`,
    "with आप it is कीजिए or करें (kijiye, karein)",
  ],
  [`(?<!${L})(?:आप|हम|वे|ये|aap|hum|ve)${near}(?:है|था)(?!${L})`, "with आप, हम and वे it is हैं or थे"],
  [`(?<!${L})मैं${near}(?:है|हैं)(?=\\s*(?:[।.!?|]|$))`, "with मैं it is हूँ"],
];
for (const [pattern, why] of AGREE)
  for (const match of text.matchAll(new RegExp(pattern, "giu"))) {
    // "आप का घर है": the word is not the one who acts.
    if (/^(?:आप|हम|वे|ये)\s+(?:का|की|के|को|से|ने)\s/u.test(match[0])) continue;
    // A second clause ("मैं जानता हूँ कि वह अच्छा है") has its own subject.
    if (
      word("हूँ|हूं|हैं|हो|कि|जो|और|लेकिन|ki|jo|aur|ho|hain|hoon").test(
        match[0].trim().split(/\s+/).slice(0, -1).join(" "),
      )
    )
      continue;
    notes.push(`“${match[0].trim()}”: ${why}.`);
  }

const SPELLING = {
  कृप्या: "कृपया",
  श्रीमति: "श्रीमती",
  उज्जवल: "उज्ज्वल",
  आर्शीवाद: "आशीर्वाद",
  आर्शिवाद: "आशीर्वाद",
  पूज्यनीय: "पूजनीय",
  चिन्ह: "चिह्न",
  सन्यासी: "संन्यासी",
  प्रशन: "प्रश्न",
  परिक्षा: "परीक्षा",
  विधार्थी: "विद्यार्थी",
  आवशयक: "आवश्यक",
  क्योकि: "क्योंकि",
  नही: "नहीं",
  मै: "मैं",
  मे: "में",
  दवाईयाँ: "दवाइयाँ",
  दवाईयां: "दवाइयां",
  निशुल्क: "निःशुल्क",
  कवियत्री: "कवयित्री",
  अतिश्योक्ति: "अतिशयोक्ति",
  दुसरा: "दूसरा",
  दुसरी: "दूसरी",
  ब्राम्हण: "ब्राह्मण",
  अनाधिकार: "अनधिकार",
  जरुर: "ज़रूर",
  जरुरत: "ज़रूरत",
  शुरु: "शुरू",
};
let fixed = text;
const slips = [];
for (const [wrong, right] of Object.entries(SPELLING)) {
  const re = word(wrong);
  if (re.test(fixed)) {
    slips.push(`${wrong} → ${right}`);
    fixed = fixed.replace(word(wrong), right);
  }
}
if (slips.length) notes.push(`Spelling: ${slips.join(", ")}.`);
const pipes = (fixed.match(/(?<=[\u0900-\u097f]\s?)\|/gu) || []).length;
if (pipes) {
  notes.push("The full stop of Hindi is ।, not |.");
  fixed = fixed.replace(/(?<=[\u0900-\u097f])\s*\|/gu, "।");
}
const hindi = (text.match(/[\u0900-\u0963\u0970-\u097f]/gu) || []).length;
const roman = (text.match(/[a-z]/gi) || []).length;
const share = hindi + roman ? Math.round((hindi / (hindi + roman)) * 100) : 0;
const script = share >= 90 ? "Devanagari" : share <= 10 ? "Roman" : "mixed";
if (script === "mixed")
  notes.push(
    `${share}% is in Devanagari and the rest in Roman letters: right only for names and English terms.`,
  );
if (/[०-९]/.test(text) && /\d/.test(text))
  notes.push("Numbers are written both as १२३ and 123: keep one.");
const long = text.split(/(?<=[.!?।|])\s+/).filter((line) => line.split(/\s+/).length > 25).length;
if (long) notes.push(`${long} sentence${long > 1 ? "s have" : " has"} more than 25 words.`);
say({
  you: forms,
  script,
  notes,
  ...(fixed === text ? {} : { fixed }),
  answer: notes.length
    ? notes.join(" ")
    : `In order: ${script} script${forms.length ? `, “${forms[0]}” all through` : ""}.`,
});
