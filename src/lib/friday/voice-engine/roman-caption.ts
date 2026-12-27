/**
 * FRIDAY · Devanagari words written the way the owner types them ("chalo jaldi batao, aaj ka kya plan hai").
 *
 * A spoken answer goes to the voice with its Hindi in Devanagari, because that is what the voice reads right. The screen
 * shows the same words in Roman Hinglish. This is that conversion, for the captions and for a chat answer a small model
 * wrote in Devanagari anyway. It is for reading, never for matching sounds (hotwords.ts and transcript-scorer.ts have
 * their own) and it never changes a stored transcript.
 *
 * It works word by word and keeps the words, their order and the space between them exactly, so a caption that is timed
 * by word number stays in step. Order of trust: the owner's own spellings below, the shared Hinglish tables
 * (config/hinglish-lexicon.json, the first spelling of a row), English words back in English, then letter rules with the
 * silent a dropped the way Hindi drops it. Latin words, digits, links and punctuation pass through. Pure.
 */
import lexicon from "../../../../config/hinglish-lexicon.json" with { type: "json" };

export type CaptionScript = "roman" | "devanagari";
export const CAPTION_SCRIPT_DEFAULT: CaptionScript = "roman";

const DEVANAGARI = /[\u0900-\u097F]/;
/** A run of Devanagari letters and signs, without its digits and the danda. */
const DEVA_RUN = /[\u0900-\u0963\u0970-\u097F\u200C\u200D]+/g;

/** Spellings of his that differ from the shared tables' first one, and small words the letter rules would miss. */
const OWN_SPELLING = `
ॐ Om|मैं main|में me|है hai|हैं hain|हूँ hoon|हो ho|था tha|थी thi|थे the|थीं thi|हाँ haan|नहीं nahi|न na|ना na|जी ji
यह ye|ये ye|वह wo|वो wo|वे ve|इस is|उस us|इन in|उन un|जो jo|सो so|कि ki|की ki|का ka|के ke|को ko|से se|ने ne|भी bhi|ही hi|तो to
पर par|और aur|या ya|क्या kya|क्यों kyun|कैसे kaise|कैसा kaisa|कैसी kaisi|कौन kaun|कौनसा kaunsa|कहाँ kahan|यहाँ yahan|वहाँ wahan|कब kab|अब ab|तब tab|जब jab
आप aap|आपका aapka|आपकी aapki|आपके aapke|आपको aapko|आपने aapne|तुम tum|तू tu|हम hum|मेरा mera|मेरी meri|मेरे mere|मुझे mujhe|तुम्हारा tumhara|तुम्हारी tumhari|तुम्हारे tumhare|तुम्हें tumhe|हमारा hamara|हमारी hamari|हमारे hamare|हमें hume|उसे use|इसे ise|उन्हें unhe|इन्हें inhe|इन्होंने inhone|उन्होंने unhone|किसी kisi|कोई koi|कुछ kuch|सब sab|सभी sabhi
अरे arre|वाह waah|ओह oh|हम्म hmm|शाबाश shabash|यार yaar|बस bas|गाँव gaon|रुको ruko|रुकिए rukiye|धीरे dheere|गांव gaon|चलो chalo|अच्छा accha|अच्छी acchi|अच्छे acche|ठीक theek|सही sahi|बहुत bahut|थोड़ा thoda|थोड़ी thodi|थोड़े thode|ज़्यादा zyada|ज्यादा zyada|जल्दी jaldi|शायद shayad|लेकिन lekin|मगर magar|फिर phir|इसलिए isliye|क्योंकि kyunki|वैसे waise|ऐसे aise|ऐसा aisa|ऐसी aisi|जैसे jaise|जैसा jaisa
गया gaya|गई gayi|गयी gayi|गए gaye|गये gaye|आया aaya|आई aayi|आयी aayi|आए aaye|आओ aao|हुआ hua|हुई hui|हुए hue|दिया diya|दी di|दिए diye|लिया liya|ली li|लिए liye|किया kiya|किए kiye|कीजिए kijiye|दीजिए dijiye|लीजिए lijiye|चाहिए chahiye|नमस्ते namaste|शुक्रिया shukriya|धन्यवाद dhanyavaad|काम kaam|नाम naam|साथ saath|हाल haal|साल saal|बाद baad|पास paas|ख़ास khaas|खास khaas|पूरा poora|पूरी poori|पूरे poore|दूसरा doosra|दूसरी doosri|ऊपर upar|नीचे neeche|ख़ुश khush|मज़ा maza|मौसम mausam|दोस्त dost|वक्त waqt|वक़्त waqt|ज़रूर zaroor|जरूर zaroor|ज़रूरत zaroorat|जरूरत zaroorat|कल kal|आज aaj|परसों parso|सुबह subah|शाम shaam|रात raat
एक ek|दो do|तीन teen|चार chaar|पाँच paanch|पांच paanch|छह chhe|छः chhe|सात saat|आठ aath|नौ nau|दस das|सौ sau|हज़ार hazaar|हजार hazaar|लाख lakh|करोड़ crore
`;

/** English words a model or an ear wrote in Devanagari, back in English (beside the shared `loanwords`). */
const ENGLISH_WORDS = `
प्रोजेक्ट project|कंपनी company|कम्पनी company|प्लान plan|एरर error|न्यूज़ news|न्यूज news|गुड good|वेट wait|कोड code|कोडिंग coding|फाइल file|फ़ाइल file|फोल्डर folder|फ़ोल्डर folder|स्क्रीन screen|ऐप app|एप app|ऐप्स apps|वेबसाइट website|इंटरनेट internet|नेटवर्क network|वाईफाई WiFi|वाई-फाई Wi-Fi|ब्लूटूथ Bluetooth|कीबोर्ड keyboard|माउस mouse|स्पीकर speaker|माइक mic|कैमरा camera|फोटो photo|फ़ोटो photo|वीडियो video|म्यूज़िक music|म्यूजिक music|सॉन्ग song|प्ले play|पॉज़ pause|स्टॉप stop|स्टार्ट start|रिस्टार्ट restart|अपडेट update|डाउनलोड download|अपलोड upload|इंस्टॉल install|सेव save|डिलीट delete|ओपन open|क्लोज़ close|क्लिक click|बटन button|लिंक link|मैसेज message|कॉल call|नंबर number|पासवर्ड password|अकाउंट account|लॉगिन login|चेक check|टेस्ट test|रिपोर्ट report|टास्क task|लिस्ट list|नोट note|नोट्स notes|रिमाइंडर reminder|कैलेंडर calendar|टाइमर timer|टाइम time|डेट date|मिनट minute|सेकंड second|सेकेंड second|घंटे ghante|ओके okay|सॉरी sorry|थैंक्यू thank you|थैंक्स thanks|हैलो hello|हेलो hello|हाय hi|बाय bye|प्लीज़ please|प्लीज please|सर sir|मैडम madam|बॉस boss|टीम team|ऑफिस office|ऑफ़िस office|स्कूल school|कॉलेज college|बैंक bank|मार्केट market|होटल hotel|टिकट ticket|ट्रेन train|फ्लाइट flight|कार car|बाइक bike|रोड road|मॉडल model|लोकल local|क्लाउड cloud|सर्वर server|डेटा data|डाटा data|सिस्टम system|विंडो window|विंडोज Windows|सेटिंग setting|सेटिंग्स settings|मोड mode|वॉइस voice|वॉल्यूम volume|फास्ट fast|स्लो slow|बेस्ट best|परफेक्ट perfect|रेडी ready|फ्री free|वर्क work|बिज़ी busy|बिजी busy|आइडिया idea|प्रॉब्लम problem|सॉल्व solve|हेल्प help|फ्राइडे FRIDAY|जेमिनी Gemini|गूगल Google|यूट्यूब YouTube|व्हाट्सऐप WhatsApp|क्रोम Chrome|जीमेल Gmail|नोटपैड Notepad
`;

// prettier-ignore
const CONSONANTS: Record<string, string> = {
  क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "n", च: "ch", छ: "chh", ज: "j", झ: "jh", ञ: "n",
  ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n", त: "t", थ: "th", द: "d", ध: "dh", न: "n",
  प: "p", फ: "ph", ब: "b", भ: "bh", म: "m", य: "y", र: "r", ल: "l", ळ: "l", व: "v",
  श: "sh", ष: "sh", स: "s", ह: "h",
};
// prettier-ignore
const WITH_NUKTA: Record<string, string> = {
  क: "q", ख: "kh", ग: "g", ज: "z", फ: "f", ड: "d", ढ: "dh", य: "y", झ: "zh",
};
type Vowel = "a" | "aa" | "i" | "ee" | "u" | "oo" | "ri" | "e" | "ai" | "o" | "au";
// prettier-ignore
const SIGNS: Record<string, Vowel> = {
  "ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "ृ": "ri", "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॉ": "o", "ॅ": "e", "ॆ": "e", "ॊ": "o",
};
// prettier-ignore
const VOWELS: Record<string, Vowel> = {
  अ: "a", आ: "aa", इ: "i", ई: "ee", उ: "u", ऊ: "oo", ऋ: "ri", ए: "e", ऐ: "ai", ओ: "o", औ: "au", ऑ: "o", ऍ: "e",
};
const VIRAMA = "\u094D";
const NUKTA = "\u093C";
const LABIAL = new Set(["प", "फ", "ब", "भ", "म"]);

/** One spelling for the many ways a word can be stored: composed letters taken apart, joiners dropped. */
const canonical = (word: string): string => word.normalize("NFD").replace(/[\u200C\u200D]/g, "");
/** A looser key: chandrabindu and anusvara are one, the nukta does not matter. */
const loose = (word: string): string =>
  canonical(word)
    .replace(/ँ/g, "ं")
    .replace(/\u093C/g, "");

type Row = [string, string];
const rowsOf = (raw: unknown): Row[] =>
  Array.isArray(raw)
    ? raw.filter((r): r is Row => Array.isArray(r) && r.every((x) => typeof x === "string"))
    : [];

let exactWords: Map<string, string> | null = null;
let looseWords: Map<string, string> | null = null;

function tables(): { exact: Map<string, string>; near: Map<string, string> } {
  if (exactWords && looseWords) return { exact: exactWords, near: looseWords };
  const exact = new Map<string, string>();
  const near = new Map<string, string>();
  const add = (deva: string, roman: string) => {
    if (!deva || !roman) return;
    if (!exact.has(canonical(deva))) exact.set(canonical(deva), roman);
    if (!near.has(loose(deva))) near.set(loose(deva), roman);
  };
  for (const pair of `${OWN_SPELLING}|${ENGLISH_WORDS}`.split(/[|\n]/)) {
    const at = pair.indexOf(" ");
    if (at > 0) add(pair.slice(0, at), pair.slice(at + 1).trim());
  }
  const data = lexicon as Record<string, unknown>;
  for (const [latin, spellings] of rowsOf(data["loanwords"]))
    for (const deva of spellings.split("|")) add(deva, latin);
  for (const key of ["sureHindi", "ambiguous", "sureHindiAdded", "sureHindiMore", "spokenHindi"])
    for (const [roman, deva] of rowsOf(data[key])) add(deva, roman.split("|")[0]!);
  exactWords = exact;
  looseWords = near;
  return { exact, near };
}

/** One written syllable: the consonants before the vowel (the last may stand alone), the vowel, a nasal sign. */
type Syllable = { onset: string[]; vowel: Vowel | null; nasal: boolean; silent: boolean };

function syllablesOf(word: string): Syllable[] {
  const out: Syllable[] = [];
  let onset: string[] = [];
  const chars = [...word];
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    if (CONSONANTS[ch] !== undefined) {
      const dotted = chars[i + 1] === NUKTA;
      if (dotted) i += 1;
      onset.push(dotted ? `${ch}${NUKTA}` : ch);
      const next = chars[i + 1];
      if (next === VIRAMA) {
        i += 1;
        // a half letter at the end of a word closes it
        if (i === chars.length - 1) out.push({ onset, vowel: null, nasal: false, silent: true });
        continue;
      }
      const sign = next === undefined ? undefined : SIGNS[next];
      if (sign) i += 1;
      out.push({ onset, vowel: sign ?? "a", nasal: false, silent: false });
      onset = [];
    } else if (VOWELS[ch]) {
      out.push({ onset, vowel: VOWELS[ch]!, nasal: false, silent: false });
      onset = [];
    } else if (ch === "ं" || ch === "ँ") {
      const last = out[out.length - 1];
      if (last) last.nasal = true;
    } else if (ch === "ः") {
      out.push({ onset: ["ह"], vowel: null, nasal: false, silent: true });
    }
  }
  return out;
}

/** The silent a: at the end of a word, and inside it between two voiced syllables (करना karna, मतलब matlab). */
function dropSilent(syllables: Syllable[]): void {
  const written = (s: Syllable) => s.vowel === "a" && !s.nasal && s.onset.length > 0;
  const last = syllables[syllables.length - 1];
  if (last && syllables.length > 1 && written(last)) {
    // mitra, karya and mahatva keep it: a glide after another consonant cannot be said without
    const tail = last.onset[last.onset.length - 1]!;
    last.silent = !(last.onset.length > 1 && ["र", "य", "व"].includes(tail));
  }
  for (let i = syllables.length - 2; i > 0; i -= 1) {
    const here = syllables[i]!;
    const next = syllables[i + 1]!;
    const before = syllables[i - 1]!;
    if (!written(here) || here.onset.length !== 1) continue;
    if (next.silent || next.onset.length !== 1 || before.silent || before.nasal) continue;
    here.silent = true;
  }
}

function onsetText(onset: string[], vowel: Vowel | null, wordStart: boolean): string {
  let out = "";
  for (let i = 0; i < onset.length; i += 1) {
    const raw = onset[i]!;
    const base = raw[0]!;
    const next = onset[i + 1];
    if (base === "ज" && next === "ञ") {
      out += "gy";
      i += 1;
      continue;
    }
    if (base === "च" && next?.[0] === "छ") continue; // ichha, not ichchha
    let letters = raw.length > 1 ? (WITH_NUKTA[base] ?? CONSONANTS[base]!) : CONSONANTS[base]!;
    if (next !== undefined && next[0] === base && letters.length > 1) letters = letters[0]!; // baccha
    if (base === "व") {
      const open = vowel === "a" || vowel === "aa" || vowel === "o";
      const after = onset[i - 1]?.[0];
      const soft = after === undefined ? wordStart : after === "स" || after === "श";
      letters = soft && open ? "w" : "v"; // wala, swagat, vishwaas; but video, mahatva
    }
    out += letters;
  }
  return out;
}

function byRule(word: string): string {
  const syllables = syllablesOf(word);
  dropSilent(syllables);
  let out = "";
  syllables.forEach((s, i) => {
    const next = syllables[i + 1];
    out += onsetText(s.onset, s.silent ? null : s.vowel, i === 0);
    if (s.silent || !s.vowel) return;
    // A long vowel is written long where a consonant closes it: kaam, theek, doodh, jaankari. Elsewhere one letter does.
    const closed = next?.silent === true && next.onset[0] !== "ह";
    const opens = i === 0 && s.onset.length === 0;
    const glides = s.onset.length === 0 && i > 0;
    const before = syllables[i - 1]?.vowel;
    if (s.vowel === "aa") out += closed || opens ? "aa" : "a";
    else if (s.vowel === "ee") out += closed ? "ee" : "i";
    else if (s.vowel === "oo") out += closed ? "oo" : "u";
    else if (s.vowel === "e" && glides && (before === "i" || before === "ee" || before === "aa"))
      out += "ye";
    else out += s.vowel;
    if (s.nasal) out += next && LABIAL.has(next.onset[0]?.[0] ?? "") ? "m" : "n";
  });
  return out;
}

const DEVA_DIGITS = /[०-९]/g;

/** One word (or any text without spaces) in Roman letters; what is not Devanagari stays as it is. */
export function romanCaptionWord(word: string): string {
  const text = String(word ?? "");
  if (!DEVANAGARI.test(text)) return text;
  return text
    .replace(DEVA_RUN, (run) => {
      const { exact, near } = tables();
      return exact.get(canonical(run)) ?? near.get(loose(run)) ?? (byRule(canonical(run)) || run);
    })
    .replace(DEVA_DIGITS, (d) => String(d.charCodeAt(0) - 0x966))
    .replace(/[।॥]/g, ".");
}

/** One stretch of text; `start` says whether it begins a sentence, and the answer whether the next stretch does. */
function convert(source: string, start: boolean): { text: string; start: boolean } {
  const text = source
    .split(/(\s+)/)
    .map((piece) => {
      if (!piece || /^\s+$/.test(piece)) return piece;
      const roman = romanCaptionWord(piece);
      // Devanagari has no capitals: a sentence that began with a Hindi word begins with one here.
      const lead = /^[^\p{L}\p{N}]*/u.exec(piece)?.[0].length ?? 0;
      const shown =
        start && DEVANAGARI.test(piece[lead] ?? "")
          ? roman.slice(0, lead) + roman.slice(lead, lead + 1).toUpperCase() + roman.slice(lead + 1)
          : roman;
      start = /[.!?।॥…]["'”’)\]]*$/.test(piece);
      return shown;
    })
    .join("");
  return { text, start };
}

/** A whole line in Roman letters: the same words in the same order with the same space between them. */
export function romanCaption(text: string): string {
  const source = String(text ?? "");
  return DEVANAGARI.test(source) ? convert(source, true).text : source;
}

/** A line for the screen in the script the owner chose. `devanagari` shows what was said as it was written. */
export function captionText(text: string, script: CaptionScript = CAPTION_SCRIPT_DEFAULT): string {
  return script === "devanagari" ? String(text ?? "") : romanCaption(text);
}

/** The same for a list of words that carry times: word i of the answer is word i of the input, always. */
export function captionWords(
  words: readonly string[],
  script: CaptionScript = CAPTION_SCRIPT_DEFAULT,
): string[] {
  if (script === "devanagari") return [...words];
  // Joined by one space and split again, so capitals follow the sentence; a word never holds a space itself.
  const shown = romanCaption(words.map((w) => String(w).replace(/\s+/g, "\u00A0")).join(" "));
  return shown.split(" ");
}

export const cleanCaptionScript = (value: unknown): CaptionScript =>
  value === "devanagari" ? "devanagari" : CAPTION_SCRIPT_DEFAULT;

/** The share of Devanagari among the letters of a text (0 to 1). */
export function devanagariShare(text: string): number {
  let deva = 0;
  let all = 0;
  for (const ch of String(text ?? "")) {
    if (/[\u0904-\u0939\u0958-\u0961]/.test(ch)) deva += 1;
    else if (!/\p{L}/u.test(ch)) continue;
    all += 1;
  }
  return all ? deva / all : 0;
}

/**
 * A chat answer in the owner's letters: Hindi that a model still wrote in Devanagari turns Roman, code blocks, inline
 * code and links stay exactly as they are. Safe on a half-streamed answer: an open code block is left alone.
 */
export function romanChatText(markdown: string): string {
  const source = String(markdown ?? "");
  if (!DEVANAGARI.test(source)) return source;
  let start = true;
  return source
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`|https?:\/\/\S+)/g)
    .map((part, i) => {
      if (i % 2) {
        start = false;
        return part;
      }
      // a heading or a list item begins a sentence of its own
      return part
        .split(/(\n)/)
        .map((line) => {
          if (line === "\n") {
            start = true;
            return line;
          }
          const done = convert(line, start);
          start = done.start;
          return done.text;
        })
        .join("");
    })
    .join("");
}
