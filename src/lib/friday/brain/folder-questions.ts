/**
 * FRIDAY · which question about her folder this is
 *
 * "Whose is this file", "tumhare folder me kaunsi file missing hai", "update ke baad kya badla", "apna folder saaf karo":
 * the words only, in English, Hinglish and Hindi, small enough for the first bundle. The answers are in folder-health.ts.
 * JavaScript's word border does not work beside Devanagari, so the Hindi patterns stand without it.
 */

export type FolderTopic =
  | "folder-health"
  | "whose-is"
  | "what-i-added"
  | "update-changes"
  | "folder-tidy"
  | "folder-undo"
  | "folder-repair"
  | "where-mine"
  | "where-to-put";

export type Place = {
  /** His words for it, in three languages; also what the answer calls it. */
  said: string;
  /** Where it lies (PATHS has a row for each, core/__tests__/folder-health.test.ts). */
  at: string[];
  /** Where a new one goes by hand, when that is a folder of his. */
  put?: string;
  /** The page that does it better than a copy by hand. */
  page: string;
};
/** Order counts: the narrower words come first ("voice samples" before "voices"). */
export const PLACES: Place[] = [
  {
    said: "chats?|conversations?|baatcheet|चैट्स|चैट|बातचीत",
    at: ["state/", "database/"],
    page: "Friday (Main Window)",
  },
  {
    said: "api\\s+keys?|passwords?\\s+vault|एपीआई\\s+की",
    at: ["security/credentials/"],
    page: "Models",
  },
  { said: "settings?|preferences?|सेटिंग्स|सेटिंग", at: ["config/", "preferences/"], page: "Settings" },
  { said: "memor(?:y|ies)|yaadein|यादें|मेमोरी", at: ["memory/"], page: "Memory" },
  {
    said: "voice\\s+(?:samples?|print)|आवाज़\\s+के\\s+नमूने",
    at: ["preferences/", "security/"],
    page: "Settings",
  },
  {
    said: "(?:ai\\s+|language\\s+|local\\s+)?models?|gguf(?:\\s+files?)?|मॉडल्स|मॉडल",
    at: ["models/"],
    put: "models/local/",
    page: "Models",
  },
  {
    said: "projects?|प्रोजेक्ट्स|प्रोजेक्ट",
    at: ["projects/"],
    put: "projects/",
    page: "Projects & Workspaces",
  },
  {
    said: "library(?:\\s+files?)?|uploads?|uploaded\\s+files?|documents?|लाइब्रेरी|दस्तावेज़",
    at: ["library/"],
    page: "Library",
  },
  { said: "backups?|safety\\s+copies|बैकअप", at: ["backup/", "backups/"], page: "Settings" },
  { said: "downloads?|डाउनलोड्स|डाउनलोड", at: ["downloads/"], page: "Install Manager" },
  { said: "logs?|लॉग", at: ["logs/"], page: "Logs" },
  { said: "voices|voice\\s+files?|आवाज़ें", at: ["voices/"], put: "voices/", page: "Models" },
  {
    said: "(?:generated|made)\\s+(?:pictures?|images?)|pictures?\\s+you\\s+made",
    at: ["assets/"],
    page: "Library",
  },
  {
    said: "fonts?|फ़ॉन्ट",
    at: ["library/imported/fonts/"],
    put: "library/imported/fonts/",
    page: "Library",
  },
  {
    said: "sounds?|साउंड",
    at: ["library/imported/sounds/"],
    put: "library/imported/sounds/",
    page: "Library",
  },
  {
    said: "skills?|स्किल्स|स्किल",
    at: ["skills/custom/", "skills/installed/"],
    put: "skills/custom/",
    page: "Skills",
  },
  {
    said: "plug-?ins?|प्लगइन्स|प्लगइन",
    at: ["plugins/installed/"],
    put: "plugins/installed/",
    page: "Plugins",
  },
  { said: "tools?|toolkits?|टूल्स|टूल", at: ["tools/custom/"], put: "tools/custom/", page: "Tools" },
  {
    said: "agents?|एजेंट्स|एजेंट",
    at: ["agents/custom/", "agents/installed/"],
    put: "agents/custom/",
    page: "Agents",
  },
  {
    said: "work\\s?flows?|वर्कफ़्लो|वर्कफ्लो",
    at: ["workflows/saved/"],
    put: "workflows/saved/",
    page: "Workflows",
  },
  { said: "modules?|मॉड्यूल", at: ["modules/custom/"], put: "modules/custom/", page: "Modules" },
  { said: "python|cuda|engines?|runtimes?|पाइथन", at: ["runtime/"], page: "Install Manager" },
];
const ANY_PLACE = PLACES.map((place) => place.said).join("|");
export const WHERE_IS = [
  new RegExp(
    `^\\s*(?:friday[,\\s]+)?where\\s+(?:is|are|do\\s+you\\s+(?:keep|save|store))\\s+(?:all\\s+)?(?:my|our)\\s+(?:own\\s+)?(${ANY_PLACE})(?:\\s+(?:saved|stored|kept|folder|on\\s+(?:this|my)\\s+(?:pc|computer|disk)|now))*[\\s?.!]*$`,
    "iu",
  ),
  new RegExp(
    `^\\s*(?:friday[,\\s]+)?(?:mer[aei]|hamar[aei]|मेर[ाीे])\\s+(?:sab\\s+|saar[aei]\\s+|सब\\s+)?(${ANY_PLACE})\\s+(?:(?:ka|ke|ki|का|के|की)\\s+(?:folder|फ़ोल्डर)\\s+)?(?:kahan|kaha|kidhar|कहाँ|कहां|किधर)(?:\\s+\\S+){0,4}[\\s?.!।]*$`,
    "iu",
  ),
];
export const WHERE_TO_PUT = [
  new RegExp(
    `^\\s*(?:friday[,\\s]+)?where\\s+(?:do|should|can|must)\\s+i\\s+(?:put|save|copy|place|keep|store)\\s+(?:(?:my|a|an|the|new|own|some)\\s+)*(${ANY_PLACE})(?:\\s+(?:file|files|folder|of\\s+my\\s+own))*[\\s?.!]*$`,
    "iu",
  ),
  new RegExp(
    `^\\s*(?:friday[,\\s]+)?(?:(?:naya|nayi|naye|apna|apni|apne|mera|meri|mere|ek|नया|नई|अपना|अपनी|एक)\\s+)*(${ANY_PLACE})(?:\\s+(?:file|files|ko|को))*\\s+(?:kahan|kaha|kidhar|कहाँ|कहां|किधर)\\s+(?:rakh|daal|dal|save|copy|रख|डाल)\\S*(?:\\s+\\S+){0,2}[\\s?.!।]*$`,
    "iu",
  ),
];
export const placeIn = (
  patterns: RegExp[],
  text: string,
): { place: Place; word: string } | null => {
  for (const pattern of patterns) {
    const word = pattern.exec(text)?.[1];
    const place = word && PLACES.find((one) => new RegExp(`^(?:${one.said})$`, "iu").test(word));
    if (place) return { place, word: word! };
  }
  return null;
};

/** Her folder, in the owner's words: "your folder", "friday folder", "apna folder", "tumhare folder". */
const HER_FOLDER = String.raw`(?:(?:your|the\s+friday|friday(?:'s)?|friday\s+k[aei]|tumhar[aei]|aapk[aei]|apn[aei])\s+(?:own\s+|root\s+)?(?:folder|installation|files?))`;
const HER_FOLDER_HI =
  "(?:(?:तुम्हार[ाीे]|आपक[ाीे]|अपन[ाीे]|फ्राइडे\\s*क[ाीे]|FRIDAY\\s*क[ाीे])\\s*(?:फ़ोल्डर|फोल्डर|फ़ाइल\\S*|फाइल\\S*))";
const END = "[\\s?.!।]*$";
/** The call before an order: "Friday, please", "zara". */
const CALL = String.raw`^\s*(?:(?:friday|please|can\s+you|could\s+you|zara|ab|now)[,\s]+)*`;
/** Politeness after it, and the end: "tidy your folder by date for the blog" is another matter. */
const DONE = String.raw`(?:\s+(?:please|now|for\s+me|up|again|abhi))*${END}`;
const either = (...sources: string[]) => new RegExp(sources.join("|"), "iu");

const TOPICS: [FolderTopic, RegExp][] = [
  [
    "folder-undo",
    either(
      String.raw`${CALL}(?:undo|take\s+back|revert)\s+(?:the\s+|that\s+|your\s+)?(?:last\s+)?(?:tidy(?:ing)?(?:[- ]?up)?|clean[- ]?up)(?:\s+(?:of|in)\s+(?:my\s+folder|${HER_FOLDER}))?${DONE}`,
      String.raw`${CALL}(?:(?:pichh?li|last|wo|folder\s+k[ei]|${HER_FOLDER}\s+k[ei])\s+)*(?:safai|tidying|tidy)\s+(?:ko\s+)?(?:wapas|undo|ulta)\s*(?:kar\S*|lo|le\s+lo)(?:\s+(?:do|dena|lo))?${DONE}`,
      `^\\s*(?:(?:FRIDAY|फ्राइडे|पिछली|वह|फ़ोल्डर\\s*की|फोल्डर\\s*की)[,\\s]+)*(?:सफ़ाई|सफाई)\\s*(?:को\\s*)?वापस\\s*(?:\\S+\\s*){0,3}${END}`,
    ),
  ],
  [
    "folder-tidy",
    either(
      String.raw`${CALL}(?:tidy(?:\s+up)?|clean(?:\s+up)?|arrange|organi[sz]e)\s+(?:up\s+)?(?:${HER_FOLDER}|my\s+(?:friday\s+)?folder)${DONE}`,
      String.raw`${CALL}(?:${HER_FOLDER}|(?:mer[aei]\s+)?folder)\s+(?:ko\s+)?(?:saaf|saf|tidy|clean|arrange|theek\s+se\s+laga)\s*(?:kar\S*|do|lo)?(?:\s+(?:do|lo|dena))?${END}`,
      String.raw`\b(?:remove|clear|delete)\s+(?:the\s+|all\s+)?(?:duplicates?|left[- ]?overs?|stray\s+files?)\s+(?:files?\s+)?(?:in|from)\s+${HER_FOLDER}\b`,
      `(?:${HER_FOLDER_HI}|^\\s*(?:(?:FRIDAY|फ्राइडे|ज़रा)[,\\s]+)*(?:मेर[ाे]\\s*)?(?:फ़ोल्डर|फोल्डर))\\s*(?:को\\s*)?(?:साफ़|साफ)\\s*(?:कर\\S*\\s*)?(?:दो|दीजिए|देना|लो)?${END}`,
    ),
  ],
  [
    "folder-repair",
    either(
      String.raw`${CALL}(?:repair|restore|fix|put\s+back)\s+(?:${HER_FOLDER}|(?:your|the)\s+(?:own\s+)?(?:missing|damaged|broken|changed)\s+files?)(?:\s+(?:in|of)\s+${HER_FOLDER})?${DONE}`,
      String.raw`\b(?:${HER_FOLDER}|(?:missing|gayab|kharab)\s+files?)\s+(?:ko\s+)?(?:theek|thik|repair|sahi|wapas)\s+(?:kar\S*|la\S*|rakh\S*)`,
      `(?:${HER_FOLDER_HI}|(?:गायब|ग़ायब|ख़राब|खराब)\\s*(?:फ़ाइल\\S*|फाइल\\S*))\\s*(?:को\\s*)?(?:ठीक\\s*कर|वापस\\s*(?:ला|रख)|रिपेयर)`,
    ),
  ],
  [
    "update-changes",
    either(
      String.raw`\bwhat\s+(?:did|has|have)\s+(?:the\s+|your\s+|this\s+)?(?:last\s+|latest\s+|new\s+)?update\s+(?:change|changed|bring|brought|add|added|do|done|replace|replaced)\b`,
      String.raw`\bwhat\s+(?:has\s+)?changed\s+(?:after|in|with|since)\s+(?:the\s+|your\s+)?(?:last\s+|latest\s+)?update\b`,
      String.raw`\bdid\s+(?:all|every)\s+(?:the\s+|your\s+)?files?\s+(?:arrive|update|come)\b`,
      String.raw`(?<!\b(?:windows|office|android|ios|phone|mobile|whatsapp|chrome|driver|nvidia|bios|game)\s+)\bupdate\s+(?:ke\s+baad|me|mein|se|ne)\s+(?:mujhme\s+|tumme\s+|tum\s+me\s+)?kya(?:\s+kya)?\s+(?:badl\S*|aaya|naya|change|laya|hua|jud\S*)`,
      String.raw`\b(?:kya\s+)?(?:sab|saari|sari)\s+files?\s+update\s+(?:hui|ho\s+gayi|hua|hain)`,
      "(?<!(?:विंडोज़|विंडोज|विंडो|फ़ोन|फोन|एंड्रॉइड)\\s*)अपडेट\\s*(?:के\\s*बाद|में|से|ने)\\s*क्या(?:\\s*क्या)?\\s*(?:बदल|आया|नया|लाया|हुआ)",
      "(?:सब|सारी|सभी)\\s*(?:फ़ाइलें|फाइलें)\\s*अपडेट",
    ),
  ],
  [
    "what-i-added",
    either(
      String.raw`^\s*(?:friday[,\s]+)?what\s+(?:all\s+)?(?:did|have)\s+i\s+(?:add(?:ed)?|install(?:ed)?|put)(?:\s+(?:myself|here|in\s+(?:you|friday|${HER_FOLDER})|to\s+(?:you|friday)))*${END}`,
      String.raw`^\s*(?:friday[,\s]+)?maine\s+(?:(?:khud|tumme|tum\s+me|friday\s+me|isme)\s+)*kya(?:\s+kya)?\s+(?:install|add|joda|jod\S*|daala|dala)(?:\s+(?:kiya|kiye|kiya\s+hai|hai|hain|gaya))*${END}`,
      "^\\s*मैंने\\s*(?:(?:ख़ुद|खुद|इसमें|तुममें)\\s*)*क्या(?:\\s*क्या)?\\s*(?:इंस्टॉल|जोड़|डाल|ऐड)",
    ),
  ],
  [
    "whose-is",
    either(
      String.raw`\bwhich\s+(?:files?|folders?|parts?|things?)\s+(?:here\s+)?(?:are|is)\s+(?:yours|mine)\b`,
      String.raw`\b(?:kaun\s*s[aei]|konsi|kaunsi)\s+(?:files?|folders?|cheez\S*)\s+(?:mer[aei]|tumhar[aei])\b`,
      String.raw`\b(?:whose|who\s+owns)\s+(?:is\s+|are\s+)?(?:the\s+|this\s+|that\s+)?(?:file|folder|plugin|skill|tool|agent|workflow|module)\b`,
      String.raw`^\s*(?:friday[,\s]+)?(?:whose|who\s+owns)\s+(?:is\s+)?(?:the\s+)?[^?.!]{2,60}?\s+(?:plugin|skill|toolkit|tool|agent|workflow|module|folder)${END}`,
      String.raw`\b(?:whose|who\s+owns)\s+(?:is\s+)?(?:the\s+)?["'\x60“]?(?:[a-z]:)?[\w.\-]*[\\/]\S+`,
      String.raw`\b(?:whose|who\s+owns)\s+(?:is\s+)?(?:the\s+)?(?:config|state|library|assets|models|memory|database|runtime|backups?|cache|temporary|projects|workspace|plugins|skills|tools|agents|modules|workflows|resources|data|security|preferences|downloads|voices|updates|engines|training|logs|debug)\s*(?:folder)?${END}`,
      String.raw`\bis\s+(?:this|that|the)\s+[\w.\- ]{0,60}?(?:file|folder|plugin|skill|tool|agent|workflow|module)\s+(?:yours\s+or\s+mine|mine\s+or\s+yours|built[- ]?in\b)`,
      String.raw`(?:^|\s)["'\x60]?\S*[\\/]\S*["'\x60]?\s+(?:file\s+|folder\s+)?(?:kisk[aei]|kis\s+k[aei])\b`,
      String.raw`\b(?:file|folder|plugin|skill|tool|agent|workflow|module)\s+(?:kisk[aei]|kis\s+k[aei]|(?:tumhar[aei]|aapk[aei])\s+hai\s+ya\s+mer[aei]|mer[aei]\s+hai\s+ya\s+(?:tumhar[aei]|aapk[aei]))\b`,
      "(?:फ़ाइल|फाइल|फ़ोल्डर|फोल्डर|प्लगइन|स्किल|टूल|[\\\\/]\\S+)\\s*(?:किसक[ाीे]|(?:तुम्हार|आपक)[ाीे]\\s*है\\s*या\\s*मेर[ाीे])",
      "(?:मेरी|मेरे|तुम्हारी|आपकी)\\s*(?:फ़ाइलें|फाइलें|फ़ोल्डर|फोल्डर)\\s*(?:कौन|कौन-)",
      "कौन\\s*सी\\s*(?:फ़ाइलें|फाइलें|फ़ाइल|फाइल)\\s*(?:मेरी|तुम्हारी|आपकी)",
    ),
  ],
  [
    "folder-health",
    either(
      String.raw`\b(?:what|which|any|are|is|show|list|find)\b[^.?!]{0,60}\b(?:missing|misplaced|stray|duplicated?s?|left[- ]?over|damaged)\b[^.?!]{0,40}\b(?:in|from|of|inside)\s+${HER_FOLDER}`,
      String.raw`\b(?:is|are)\s+(?:any|all|some)\s*(?:of\s+)?${HER_FOLDER}\s+(?:missing|there|ok(?:ay)?|damaged|complete|in\s+place)\b`,
      String.raw`\b(?:show|list|find)\s+(?:me\s+)?(?:the\s+|all\s+|your\s+)*(?:stray|misplaced|left[- ]?over)\s+(?:files?|things?|folders?)\b`,
      String.raw`^\s*(?:friday[,\s]+|please\s+)*(?:check|verify|inspect)\s+(?:all\s+)?${HER_FOLDER}${END}`,
      String.raw`${HER_FOLDER}\s+(?:me|mein|ki|ka|ke)\s+[^.?!]{0,30}\b(?:missing|gayab|gayb|galat\s+jagah|duplicate|do\s+baar|kharab)\b`,
      String.raw`\b(?:tumhar[aei]|aapk[aei])\s+(?:koi\s+|saari\s+|sab\s+)?files?\b[^.?!]{0,30}\b(?:missing|gayab|kharab|badli)\b`,
      String.raw`\b(?:galat|gallat)\s+jagah\s+(?:rakhi|rakhe|padi|pade|wali)\s*(?:hui\s+|hue\s+)?(?:files?|cheez\S*|folders?)`,
      String.raw`^\s*(?:friday[,\s]+)*${HER_FOLDER}\s+(?:ko\s+)?(?:check|jaanch|verify)\s*(?:kar\S*|do)?(?:\s+(?:do|lo))?${END}`,
      "कौन\\s*सी\\s*(?:फ़ाइल|फाइल)\\S*\\s*(?:ग़ायब|गायब|मिसिंग)",
      "(?:फ़ाइल|फाइल)\\S*\\s*(?:ग़ायब|गायब)\\s*(?:है|हैं|तो)",
      `${HER_FOLDER_HI}\\s*(?:को\\s*|की\\s*|में\\s*)?(?:जाँच|जांच|चेक|कुछ\\s*(?:ग़ायब|गायब|ग़लत|गलत))`,
      "(?:ग़लत|गलत)\\s*जगह\\s*(?:रखी|पड़ी)",
    ),
  ],
];

/** These do something, so a line that forbids it or asks how it is done is none of them. */
const CHANGES = new Set<FolderTopic>(["folder-tidy", "folder-undo", "folder-repair"]);
const NOT_AN_ORDER =
  /\b(?:don'?t|don’t|do\s+not|never|mat|kaise|kyu\w*|how|why|should)\b|(?:^|\s)(?:मत|कैसे|क्यों)(?=\s|$)/iu;

/** The question about her folder in this line, or null. */
export function folderTopic(text: string): FolderTopic | null {
  if (placeIn(WHERE_IS, text)) return "where-mine";
  if (placeIn(WHERE_TO_PUT, text)) return "where-to-put";
  for (const [topic, pattern] of TOPICS)
    if (pattern.test(text) && !(CHANGES.has(topic) && NOT_AN_ORDER.test(text))) return topic;
  return null;
}
