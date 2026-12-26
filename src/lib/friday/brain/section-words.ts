/**
 * One spelling for the small words of an order, so the grammar of a section reads English, Hinglish and Hindi with the
 * same patterns: "मेरे प्रॉम्प्ट दिखाओ" and "mere prompts dikhao" are one line. A name the owner says stays a name; it is
 * compared folded too (`folded(name)`).
 */
const WORDS: readonly [source: string, latin: string][] = [
  ["प्रॉम्प्ट्स|प्रॉम्प्टों|प्रोम्प्ट्स", "prompts"],
  ["प्रॉम्प्ट|प्रोम्प्ट|प्रांप्ट", "prompt"],
  ["पैक्स|पैकों", "packs"],
  ["पैक", "pack"],
  ["स्किल", "skill"],
  ["मेरे|मेरा|मेरी", "mere"],
  ["सारे|सभी|सब", "sab"],
  ["दिखाओ|दिखाइए|दिखाना|दिखा दो|दिखाएं|दिखाएँ", "dikhao"],
  ["बताओ|बताइए|बता दो", "batao"],
  ["चालू|शुरू", "chalu"],
  ["ऑन", "on"],
  ["ऑफ़|ऑफ", "off"],
  ["बंद", "band"],
  ["चलाओ|चलाइए|चला दो", "chalao"],
  ["लगाओ|लगाइए|लगा दो", "lagao"],
  ["हटाओ|हटाइए|हटा दो|मिटाओ|मिटा दो", "hatao"],
  ["डिलीट", "delete"],
  ["बनाओ|बनाइए|बना दो", "banao"],
  ["बदलो|बदल दो", "badlo"],
  ["जोड़ो|जोड़ दो|जोड़ो|डालो|डाल दो", "jodo"],
  ["निकालो|निकाल दो", "nikalo"],
  ["ढूंढो|ढूँढो|खोजो", "dhundo"],
  ["कॉपी", "copy"],
  ["सेव", "save"],
  ["पिन", "pin"],
  ["इस्तेमाल|यूज़|यूज", "use"],
  ["करो|कर दो|कीजिए|करना", "karo"],
  ["कौन से|कौनसे|कौन-से|कौन सा|कौनसा", "kaunse"],
  ["कितने", "kitne"],
  ["क्या", "kya"],
  ["करता|करती", "karta"],
  ["हैं|है", "hai"],
  ["नाम", "naam"],
  ["लिए", "liye"],
  ["कोई", "koi"],
  ["एक", "ek"],
  ["नया|नयी|नई", "naya"],
  ["जो", "jo"],
  ["यह|ये|इस|इसे", "ye"],
  ["में", "me"],
  ["पर", "par"],
  ["से", "se"],
  ["का", "ka"],
  ["की", "ki"],
  ["के", "ke"],
  ["को", "ko"],
  ["और", "aur"],
];
const RULES = WORDS.map(
  ([source, latin]) =>
    [new RegExp(`(?<![\\p{L}\\p{M}])(?:${source})(?![\\p{L}\\p{M}])`, "giu"), latin] as const,
);
/** Ways one word is typed in Hinglish. */
const TYPED: readonly [RegExp, string][] = [
  [/\b(?:dikha\s*do|dikhaiye|dikhana)\b/gi, "dikhao"],
  [/\b(?:bata\s*do|bataiye)\b/gi, "batao"],
  [/\b(?:chala\s*do|chalaiye)\b/gi, "chalao"],
  [/\b(?:laga\s*do|lagaiye)\b/gi, "lagao"],
  [/\b(?:hata\s*do|hataiye|mita\s*do|mitao)\b/gi, "hatao"],
  [/\b(?:bana\s*do|banaiye|banana hai)\b/gi, "banao"],
  [/\b(?:badal\s*do)\b/gi, "badlo"],
  [/\b(?:jod\s*do|daalo|dalo|daal\s*do|dal\s*do)\b/gi, "jodo"],
  [/\b(?:nikal\s*do|nikaal\s*do|nikaalo)\b/gi, "nikalo"],
  [/\b(?:dhoondo|dhundho|khojo)\b/gi, "dhundo"],
  [/\b(?:kar\s*(?:do|dena|dijiye)|kijiye|kariye)\b/gi, "karo"],
  [/\b(?:kaun\s*se|kon\s*se|kaunsa|kaun\s*sa)\b/gi, "kaunse"],
  [/\b(?:hain|he)\b/gi, "hai"],
  [/\b(?:chaalu|shuru)\b/gi, "chalu"],
  [/\b(?:bandh)\b/gi, "band"],
  [/\b(?:nam)\b/gi, "naam"],
  [/\b(?:liye|lie)\b/gi, "liye"],
  [/\b(?:mera|meri)\b/gi, "mere"],
  [/\b(?:sabhi|saare|sare)\b/gi, "sab"],
];

/** The line with those words in one spelling; letters of names keep their case. */
export function folded(text: string): string {
  let out = String(text ?? "").normalize("NFC");
  if (/[\u0900-\u097f]/.test(out)) for (const [from, to] of RULES) out = out.replace(from, to);
  for (const [from, to] of TYPED) out = out.replace(from, to);
  return out.replace(/[ \t]+/g, " ").trim();
}

/** A name or a line for comparing: folded, small letters, only words. */
export const plain = (text: string): string =>
  folded(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();

/** Everyday names of a subject, in the word FRIDAY's parts are described with. */
const SUBJECTS: Record<string, string> = {
  padhai: "study",
  padhaai: "study",
  पढ़ाई: "study",
  पढाई: "study",
  paisa: "money",
  paise: "money",
  पैसे: "money",
  पैसा: "money",
  shop: "business",
  dukan: "business",
  dukaan: "business",
  dukandari: "business",
  vyapar: "business",
  karobar: "business",
  दुकान: "business",
  व्यापार: "business",
  kharcha: "expense",
  kharche: "expense",
  खर्चा: "expense",
  naukri: "job",
  नौकरी: "job",
  safar: "travel",
  yatra: "travel",
  यात्रा: "travel",
  khana: "kitchen",
  खाना: "kitchen",
  sehat: "health",
  सेहत: "health",
  chutti: "leave",
  बैटरी: "battery",
  मेल: "mail",
  बिल: "bill",
  फाइल: "file",
  फ़ाइल: "file",
};
export const subjectWord = (word: string): string => SUBJECTS[word.toLowerCase()] ?? word;

/** The polite start of an order goes; what is left begins with the order itself. */
export const ordered = (line: string): string =>
  folded(line)
    .replace(/^(?:(?:hey|ok|okay|please|friday|zara|jara|can you|could you|will you)[\s,]+)+/i, "")
    .trim();

/**
 * The name a line means. "Delete the My Travel pack" speaks of "My Travel" when there is one, else of "Travel": "my" is
 * a small word or a part of the name, and only the names can tell.
 */
export function nameSaid(line: string, target: string, names: readonly string[]): string {
  const whole = ["my", "mere", "the", "new"]
    .map((word) => plain(`${word} ${target}`))
    .find(
      (said) =>
        ` ${plain(line)} `.includes(` ${said} `) && names.some((name) => plain(name) === said),
    );
  return whole ?? target;
}

/** Which of the named rows a said name means: exact first, then the one whose words are all said, or all in it. */
export function namedRow<T>(rows: readonly T[], said: string, namesOf: (row: T) => string[]): T[] {
  const want = plain(said);
  if (!want) return [];
  const names = rows.map((row) => ({ row, names: namesOf(row).map(plain).filter(Boolean) }));
  const exact = names.filter((one) => one.names.includes(want));
  if (exact.length) return exact.map((one) => one.row);
  const joined = want.replace(/ /g, "");
  const close = names.filter((one) => one.names.some((name) => name.replace(/ /g, "") === joined));
  if (close.length) return close.map((one) => one.row);
  const words = want.split(" ").filter((word) => word.length > 1);
  if (!words.length) return [];
  return names
    .filter((one) =>
      one.names.some((name) => {
        const parts = name.split(" ");
        return words.every((word) => parts.includes(word));
      }),
    )
    .map((one) => one.row);
}
