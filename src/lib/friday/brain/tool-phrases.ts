/**
 * FRIDAY · tool phrases
 *
 * How a request is compared with the example phrases of a toolkit action (`phrases` in tool.json), in English,
 * Hinglish and Devanagari. The words of both sides are reduced to the same small vocabulary ("dikhao", "दिखाओ" and
 * "show" are one word; a path, a link, a number and a quoted text are typed marks), and a phrase is worth what its
 * rare words are worth. The tool router uses the result to rank actions; nothing here runs anything.
 *
 * It also reads the shape of a request: the command part (what the owner asks) apart from the content he pasted, a
 * question, a "do not", and the steps of a chain. A change to the PC is proposed only from the command part.
 */

import { foldScript, splitConnected } from "./lexicon";

export const URL_RE = /\bhttps?:\/\/[^\s"'<>`]+/gi;
const EXT =
  "txt|md|csv|tsv|json|ndjson|jsonl|pdf|docx?|odt|rtf|epub|xlsx?|ods|pptx?|zip|7z|rar|tar|tgz|gz|log|ini|toml|ya?ml|xml|html?|jsx?|tsx?|cjs|mjs|py|java|class|cpp|cc|c|h|exe|tex|dot|srt|opml|eml|png|jpe?g|gif|webp|bmp|tiff?|heic|ico|svg|mp3|wav|m4a|ogg|flac|mp4|mkv|mov|avi|webm|ics|sqlite|db";
/** Words that stand beside a path in a request and are no part of its name. */
const BESIDE_PATH =
  "to|into|and|or|as|then|if|is|are|has|have|for|by|on|at|in|of|with|from|about|using|every|please|now|folder|file|directory|drive|" +
  "ko|se|me|mein|aur|ka|ki|ke|par|pe|kya|kitn[aie]|karo|kar|kardo|karna|do|dikhao|batao|kholo|hatao|padho|banao|chalao|bhejo|" +
  "delete|remove|copy|move|read|open|show|rename|scan|check|zip|backup|" +
  "को|से|में|और|का|की|के|पर|क्या|करो|कर|दो|दिखाओ|बताओ|खोलो|हटाओ|पढ़ो|डिलीट|कॉपी";
/**
 * A Windows path. Spaces are part of it when what follows them still belongs to it: another folder's backslash, a
 * file's ending, or capitalised words up to the end of the request ("C:\\My Files\\old photo.jpg", "C:\\My Files").
 * Cut at the first space it would name another file.
 */
const PATH_WORD = String.raw`(?<!\.(?:${EXT})) (?!(?:${BESIDE_PATH})(?:\s|$))`;
export const WIN_PATH_RE = new RegExp(
  String.raw`\b[A-Za-z]:\\[^\s"'<>|?*]*(?:` +
    // ... words to the end of the request (`winPath` keeps the capitalised ones).
    String.raw`(?:${PATH_WORD}[^\s"'<>|?*:.]+){1,6}(?=\s*$)|` +
    // or up to a file's ending or another folder's backslash.
    String.raw`(?:${PATH_WORD}[^\s"'<>|?*:]+){1,8}(?:(?<=\.(?:${EXT}))|(?<=\\[^\s"'<>|?*]*))(?![^\s,;!)\]]))?`,
  "gi",
);
/** A match of WIN_PATH_RE without the plain words behind it: "D:\\bk fine" is D:\\bk, "C:\\My Files" is the folder. */
export function winPath(match: string): string {
  const at = match.lastIndexOf("\\");
  if (kindOfPath(match) || new RegExp(String.raw`\.(?:${EXT})$`, "i").test(match)) return match;
  const words = match.slice(at + 1).split(" ");
  while (words.length > 1 && !/^[\p{Lu}\p{N}(]/u.test(words[words.length - 1]!)) words.pop();
  return match.slice(0, at + 1) + words.join(" ");
}
export const UNIX_PATH_RE = /(?:^|\s)((?:~|\.{1,2})?\/[^\s"'<>`]+)/g;
export const FILE_RE = new RegExp(
  String.raw`(?<![\w.-])[\p{L}\p{M}\p{N}_][\p{L}\p{M}\p{N}_.-]*\.(?:${EXT})(?![\w-])`,
  "giu",
);
/** A file below a folder, said without quotes ("bills/one.csv", "bills\\one.csv"). */
export const RELATIVE_FILE_RE =
  /(?<![\p{L}\p{N}\w:./\\-])(?:[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_.-]*[\\/])+[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_.-]*\.[a-z0-9]{1,8}(?![\w/\\-])/giu;
/** A folder said with its slash ("archive/", "bills\\2026\\"). */
export const RELATIVE_FOLDER_RE =
  /(?<![\p{L}\p{N}\w:./\\-])(?:[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_.-]*[\\/])+(?=\s|$)/giu;
/** The whole text is the name of a file ("my bills/one two.csv"), spaces and all. */
export const isFileName = (text: string): boolean => {
  if (text.length > 260 || /[\n<>|?*"]/.test(text)) return false;
  const last = [...text.matchAll(FILE_RE)].pop();
  return last !== undefined && last.index + last[0].length === text.length;
};
export const HOST_RE =
  /(?<![@\w.-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(?::(\d{1,5}))?(?![\w-])/gi;
export const QUOTED_RE =
  /"([^"]{1,4000})"|“([^”]{1,4000})”|(?<=^|\s)'([^']{1,4000})'(?=$|[\s.,!?;:])|`([^`]{1,4000})`/g;
export const COLOR_RE = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})\b|\b(?:rgb|hsl)a?\([^)]{3,40}\)/i;

/** Codes that say by their shape what they are. */
export const CVE_RE = /\bCVE-\d{4}-\d{4,7}\b/gi;
export const IFSC_RE = /\b[A-Z]{4}0[A-Z0-9]{6}\b/gi;

/** "owner/name" as GitHub writes a repository; the second form also when the name looks like a file ("vercel/next.js"). */
export const REPO_RE = /(?<![\w./\\-])[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*(?![\w/\\-])/;
const REPO_FILE_RE =
  /(?<![\w./\\:-])[A-Za-z0-9][\w-]*\/[A-Za-z0-9][\w-]*\.(?:js|ts|py)(?![\w/\\-])/;

/** The kinds a file extension stands for, in the words the toolkits use for them. */
const EXT_KINDS: [RegExp, string][] = [
  [/^pdf$/, "pdf"],
  [/^(?:png|jpe?g|gif|webp|bmp|tiff?|heic|ico|svg)$/, "image"],
  [/^(?:mp4|mkv|mov|avi|webm)$/, "video"],
  [/^(?:mp3|wav|m4a|ogg|flac)$/, "audio"],
  [/^(?:xlsx?|ods|csv|tsv)$/, "sheet"],
  [/^(?:zip|7z|rar|tar|tgz|gz)$/, "zip"],
  [/^(?:docx?|odt|rtf|epub)$/, "word"],
  [/^(?:sqlite|db)$/, "database"],
  [/^(?:json|ya?ml|xml|toml|ini)$/, "json"],
  [/^md$/, "markdown"],
  [/^pptx?$/, "slides"],
];

/** The kind a path belongs to by its extension, or "" for a folder, a plain text file or a script. */
export function kindOfPath(path: string): string {
  const ext = /\.([a-z0-9]{1,8})$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  return EXT_KINDS.find(([re]) => re.test(ext))?.[1] ?? "";
}

/** Words of several parts that mean one thing, before the text is cut into words. */
const joined = (source: string) => new RegExp(`(?<!\\S)(?:${source})(?!\\S)`, "g");
const KAR = "(?:kar\\S*|कर\\S*)(?: do| dena| dijiye)?";
const JOINED: [RegExp, string][] = [
  [joined("(?:turn|switch) (?:the |my )?(\\S+(?: \\S+)?) on"), "$1 switchon"],
  [joined("(?:turn|switch) (?:the |my )?(\\S+(?: \\S+)?) off"), "$1 stop"],
  [joined(`turn on|switch on|(?:on|chalu|ऑन|चालू) ${KAR}`), "switchon"],
  [
    joined(`turn off|switch off|(?:off|band|ऑफ|बंद|बन्द) ${KAR}|rok do|roko|रोको|रोक do|रोक दो`),
    "stop",
  ],
  [joined("how many|how much|how big|how long|kitna|kitni|kitne"), "howmany"],
  [
    joined(
      "look up|search for|dhoo?nd?h?\\S*(?: do)?|dhund\\S*(?: do)?|khoj\\S*|ढूंढ\\S*(?: do)?|खोज\\S*(?: do)?",
    ),
    "search",
  ],
  [joined("(?:how far|(?:howmany|kitn\\S*) (?:door|dur|doori|दूर|दूरी))"), "distance"],
  [joined("(?:air|hawa|हवा) (?:ki |की )?(?:quality|kaisi|kharab|saaf)"), "aqi"],
  [
    joined("hour by hour|every hour|har ghant\\S*|(?:ghanta|ghante) (?:ghanta|ghante)|हर घंट\\S*"),
    "hourly",
  ],
  [joined("coming up"), "next"],
  // "Left" is a side, except of something that runs out ("how much battery is left").
  [joined("(?:is|are) left|left on|remaining"), "left2"],
  [joined("back up"), "backup"],
  [joined("unzip|unpack|अनजिप"), "unzip zip"],
  [joined("wi-fi|wi fi|वाईफाई|वायफाय"), "wifi"],
  [joined("cut out|cut|kaat\\S*(?: do)?|काट\\S*(?: do)?"), "trim"],
  [joined("speed up"), "faster"],
  [joined("slow down"), "slower"],
  [joined("screen shot"), "screenshot"],
  [joined("(?:yaad|याद) (?:dila\\S*|दिला\\S*)(?: dena| do)?|remind me|remind"), "remind"],
  [joined("(?:yaad|याद) (?:rakh\\S*|रख\\S*)|remember that"), "remember"],
  [joined("(?:yaad|याद) (?:hai|है)"), "recall"],
  [joined("(?:bhool|भूल) (?:ja\\S*|जा\\S*)"), "forget"],
  [joined("(?:a )?while ago"), "before"],
  // "Right now" is no side of the screen.
  [joined("right now|right away"), "now"],
  // "Louder" is about sound; "increase" and "badhao" are about whatever is named.
  [joined("louder"), "volume louder"],
  [joined("quieter|softer"), "volume smaller"],
  [joined("get rid of"), "delete"],
  [joined("pin code|पिन कोड"), "pincode"],
  [joined("kis (?:jagah|jageh)|किस जगह"), "where"],
  // "haal hi me" is lately; "kya haal hai" asks how someone is.
  [joined("(?:haal|हाल) (?:hi|ही|me|mein|में)(?: (?:me|mein|में))?"), "last"],
  [joined("aas (?:paas|पास)|आस (?:paas|पास)"), "nearby"],
  [joined("(?:chal|चल) (?:raha|rahi|rahe)"), "running"],
  [joined("naya kya|kya naya|what'?s new"), "new"],
];

const GROUPS: Record<string, string> = {
  show: "show dikhao dikha dikhaiye dikhana batao bata bataiye bataana display tell view see dekho list दिखाओ दिखा दिखाइए बताओ बता बताइए देखो दिखाना लिस्ट",
  make: "make create generate build banao bana banaiye banana made making बनाओ बना बनाइए बनाना draw",
  open: "open kholo khol kholna opened visit खोलो खोल खोलना ओपन",
  distance: "distance doori far दूरी",
  run: "run play start launch begin chalao chala chalana shuru execute trigger चलाओ चला शुरू",
  stop: "stop cancel end quit disable close kill band बंद कैंसल रद्द exit",
  switchon: "enable chalu चालू",
  delete:
    "delete remove erase wipe trash hatao hata hatana mitao mita uda हटाओ हटा हटाना मिटाओ मिटा डिलीट clear",
  clean: "clean cleanup saaf saf safai साफ junk",
  convert: "convert change turn badlo badal badalna transform बदलो बदल बदलना बदलें कन्वर्ट",
  search: "search find locate google सर्च",
  smaller:
    "compress shrink smaller reduce chhota chota chhoti chota कम kam compact कंप्रेस छोटा lighter lower decrease quieter dim",
  louder: "louder increase badhao badha raise higher बढ़ाओ बढाओ बढ़ा बढा brighter",
  put: "put add lagao laga lagana daalo daal jodo jod attach डालो जोड़ो जोडो लगाओ लगा",
  write: "write likho likh likhna type draft लिखो लिख",
  read: "read padho padh padhna padhao पढ़ो पढो पढ़ पढ",
  send: "send bhejo bhej भेजो भेज",
  check: "check verify inspect jaancho janch jaanch चेक जांच जांचो जाँच",
  fix: "fix repair theek thik ठीक",
  copy: "copy copies कॉपी",
  move: "move मूव",
  save: "save store keep rakho rakh lelo सेव रखो",
  merge: "merge combine join concatenate milao mila मिलाओ मर्ज",
  split: "split alag अलग",
  weather: "weather mausam मौसम वेदर",
  rain: "rain raining barish baarish बारिश barsaat umbrella chhata छाता",
  news: "news khabar khabren khabrein samachar headlines headline खबर खबरें समाचार न्यूज",
  volume: "volume awaaz awaz aawaz sound आवाज आवाज़ वॉल्यूम",
  time: "time samay baje समय टाइम बजे",
  image:
    "image images photo photos picture pictures pic pics tasveer tasvir foto फोटो तस्वीर इमेज png jpg jpeg फ़ोटो",
  video: "video videos clip clips film वीडियो",
  audio: "audio song mp3 gaana gana गाना ऑडियो",
  pdf: "pdf pdfs पीडीएफ",
  sheet: "excel xlsx spreadsheet spreadsheets csv workbook एक्सेल सीएसवी",
  word: "word docx वर्ड",
  zip: "zip archive archives tar जिप ज़िप",
  file: "file files फाइल फ़ाइल फाइलें फ़ाइलें फाइलों फ़ाइलों",
  folder: "folder folders directory फोल्डर फ़ोल्डर",
  app: "app apps application applications program programs software ऐप एप ऐप्स प्रोग्राम",
  pc: "pc computer laptop system machine पीसी कंप्यूटर लैपटॉप सिस्टम",
  internet: "internet net online इंटरनेट नेट",
  screen: "screen display monitor monitors screens displays स्क्रीन",
  disk: "disk drive drives storage space jagah डिस्क जगह स्टोरेज",
  reminder: "reminder reminders रिमाइंडर",
  alarm: "alarm alarms अलार्म",
  timer: "timer timers countdown टाइमर",
  note: "note notes नोट नोट्स",
  email: "email mail emails mails ईमेल मेल",
  letter: "letter application patra patr आवेदन पत्र चिट्ठी",
  meaning: "meaning matlab arth mean means definition define मतलब अर्थ",
  duplicate: "duplicate duplicates repeated same डुप्लीकेट डुप्लिकेट",
  password: "password passwords पासवर्ड",
  battery: "battery बैटरी charge",
  website: "website site webpage page pages वेबसाइट पेज",
  link: "link links url urls लिंक",
  phone: "phone android mobile फोन मोबाइल फ़ोन",
  text: "text टेक्स्ट",
  markdown: "markdown md",
  colour: "colour colours color colors rang रंग",
  pull: "pr prs",
  request: "request requests",
  cpu: "cpu processor सीपीयू प्रोसेसर",
  ram: "ram memory रैम",
  virus: "virus antivirus defender firewall एंटीवायरस",
  python: "python पायथन",
  shutdown: "shutdown restart reboot restarted रीस्टार्ट",
  rename: "rename",
  rotate: "rotate ghumao ghuma ghumana घुमाओ",
  good: "good fine sahi सही",
  half: "half aadha aadhe",
  unit: "feet foot ft inch inches cm mm km mile miles meter metre meters metres kg gram grams kilo pound pounds lb lbs ounce litre liter litres ml celsius fahrenheit",
  today: "today aaj आज",
  tomorrow: "tomorrow kal कल",
  last: "last latest pichla pichle pichli recent recently आखिरी पिछला पिछले पिछली newest",
  big: "big biggest large largest bada bade badi huge बड़ा बड़े बड़ी बडी बडा बडे heavy",
  old: "old purana purane purani पुराना पुराने पुरानी stale",
  difference: "difference farak fark different compare फर्क फ़र्क अंतर diff",
  who: "who kaun कौन whose kiska kiski किसका किसकी",
  summary: "summary summarise summarize saar saransh सारांश सार summarised",
  translate: "translate anuvad translation अनुवाद ट्रांसलेट",
  record: "record recording recordings रिकॉर्ड रिकॉर्डिंग",
  print: "print printout printing प्रिंट",
  printer: "printer printers प्रिंटर",
  network: "network नेटवर्क",
  bluetooth: "bluetooth ब्लूटूथ",
  brightness: "brightness bright roshni ब्राइटनेस",
  mouse: "mouse माउस",
  install: "install installed इंस्टॉल इंस्टाल इन्स्टॉल",
  uninstall: "uninstall अनइंस्टॉल",
  update: "update updates upgrade upgrades updated outdated अपडेट",
  download: "download downloads downloaded डाउनलोड",
  process: "process processes प्रोसेस",
  service: "service services सर्विस",
  startup: "startup autostart स्टार्टअप",
  crash: "crash crashed crashes क्रैश",
  error: "error errors problem problems dikkat gadbad wrong एरर",
  commit: "commit commits कमिट",
  branch: "branch branches",
  issue: "issue issues bugs",
  port: "port ports",
  secret: "secret secrets सीक्रेट vault वॉल्ट",
  clipboard: "clipboard copied क्लिपबोर्ड",
  history: "history हिस्ट्री इतिहास",
  chart: "chart graph plot चार्ट ग्राफ",
  price: "price prices rate rates bhav daam keemat kimat रेट भाव दाम कीमत",
  dollar: "dollar dollars usd डॉलर",
  rupee: "rupee rupees rupaye rupay inr रुपये रुपए रुपया",
  percent: "percent percentage % pratishat प्रतिशत",
  minute: "minute minutes min mins मिनट hour hours ghanta ghante घंटा घंटे second seconds सेकंड",
  test: "test tests टेस्ट",
  window: "window windows विंडो",
  backup: "backup बैकअप",
  settings: "settings setting सेटिंग्स सेटिंग",
  temperature: "temperature temp garam गर्म तापमान hot",
  command: "command commands कमांड",
  prompt: "prompt प्रॉम्प्ट",
  password2: "strong मजबूत mazboot",
  table: "table tables टेबल",
  database: "database db sqlite डेटाबेस",
  row: "row rows पंक्तियाँ पंक्ति पंक्तियां",
  sleep: "sleep sone सोने awake",
  speed: "faster fast तेज tez",
  left: "left baayein bayein बाएं",
  right: "daayein dayein दाएं",
  dark: "dark डार्क",
  light: "light लाइट",
  mode: "mode मोड",
  language: "language bhasha भाषा",
  hindi: "hindi हिंदी हिन्दी",
  english: "english angrezi अंग्रेजी अंग्रेज़ी",
  number: "number numbers sankhya नंबर संख्या",
  secure: "secure safe surakshit सुरक्षित",
  why: "why kyun kyu kyon क्यों क्यूं क्यूँ",
  where: "where kahan kahaan kidhar कहां कहाँ किधर",
  next: "next agla agli agle upcoming अगला अगली अगले",
  days: "days day din दिन",
  before: "before earlier previously ago pehle पहले",
  expense: "expense expenses kharcha kharche kharch paid spent spend spending खर्चा खर्चे खर्च",
  holiday: "holiday holidays chhutti chhuttiyan छुट्टी छुट्टियां छुट्टियाँ",
  birthday: "birthday birthdays janamdin जन्मदिन",
  licence: "licence license licenses लाइसेंस",
  vulnerability: "vulnerability vulnerabilities vulnerable",
  bad: "bad dangerous khatarnak serious severe खतरनाक",
  silence: "silence silences silent pauses khamoshi खामोशी",
  minimize: "minimize minimise",
  organize: "organize organise",
  healthy: "healthy healthier",
  slow: "slow dheema dheemi slowing धीमा धीमी",
  front: "front saamne सामने",
  inside: "inside andar अंदर",
  left2: "bachi bacha bache बची बचा बचे",
  driving: "driving",
  blank: "spaces blanks",
  use: "use using consuming eating hogging",
  default: "default डिफॉल्ट डिफ़ॉल्ट",
  slides: "slides slide ppt pptx powerpoint presentation presentations प्रेजेंटेशन स्लाइड",
  words: "words shabd शब्द",
  date: "date tareekh tarikh taarikh तारीख",
  earthquake: "earthquake earthquakes quake quakes bhukamp bhookamp भूकंप भूकम्प",
  moon: "moon chand chaand chandrama चांद चाँद चंद्रमा",
  back: "back wapas vapas वापस",
  opposite: "opposite ulta vilom antonym antonyms उल्टा उलटा विलोम",
  dice: "dice paasa paasaa paase pasa पासा पासे",
  coin: "coin sikka sikke सिक्का सिक्के",
  throw: "throw toss phenko phenk feko fenko uchhalo uchalo uchhal uchal फेंको फेंक उछालो उछाल",
};

const CANON = new Map<string, string>();
for (const [token, list] of Object.entries(GROUPS)) {
  for (const word of list.split(/\s+/)) CANON.set(foldScript(word), token);
}

/**
 * How a Roman Hindi word sounds, whatever its spelling: "chutti" and "chhutti", "kyoon" and "kyun", "wala" and "vala"
 * are one word. Used only for a word the vocabulary does not know as written.
 */
const sound = (word: string): string =>
  /^[a-z]{4,}$/.test(word)
    ? word
        .replace(/([^aeiou])h?\1h/g, "$1$1h")
        .replace(/aa+/g, "a")
        .replace(/ee+/g, "i")
        .replace(/oo+/g, "u")
        .replace(/chh/g, "ch")
        .replace(/w/g, "v")
        .replace(/([b-df-hj-np-tv-z])\1/g, "$1")
    : word;
const BY_SOUND = new Map<string, string>();
for (const [word, token] of CANON)
  if (/^[a-z]{4,}$/.test(word) && !BY_SOUND.has(sound(word))) BY_SOUND.set(sound(word), token);

/** Words that say nothing about which action is meant. */
const FILLER = new Set(
  (
    "haan haanji yes yeah हां हाँ a an the this that these those it its is are am be was my me mine i you your we us our please pls plz friday hey hi hello ok okay " +
    "can could would will shall do does did for to of in on at from with by and or as so just now some any all every there have has had get give let " +
    "which what whats kya kaunsa kaunsi kaunse kaun-sa ka ki ke ko se me mein mei mai main par pe hai hain ho hoon hu hua hui hue kar karo karna kardo kardena karke " +
    "do dena de dijiye dedo lo le lena kijiye karein karoge doge dogi mera meri mere mujhe mujhko tum tumhara aap zara jara abhi yeh ye wo woh is us iska iski uska uski isko usko " +
    "wala wali wale pada padi pade hota hoti hote पड़ा पड़ी पड़े होता होती होते liye ek one two teen three char four paanch five kuch doing whats kab chahiye called named naam side thoda thodi haal हाल little bit  sab saare saari saara sari sare raha rahi rahe tha thi the ne bhi toh to aur up out into about want wants need wanna " +
    "इसका इसकी इसके उसका उसकी उसके क्या का की के को से में मे पर है हैं हो हूं हुआ हुई करो कर करना दो दे दीजिए लो मेरा मेरी मेरे मुझे तुम आप ज़रा जरा अभी यह ये वो इस उस इसे उसे सब सारे सारी एक और भी " +
    "कौन सा सी से कौनसा कौनसी कौनसे ही तक naam नाम कि"
  )
    .split(/\s+/)
    .map((word) => foldScript(word)),
);

/** A word that carries no meaning of its own in a request ("the", "karo", "मुझे"). */
export const isSmallWord = (word: string): boolean => FILLER.has(foldScript(word));

const stem = (word: string): string =>
  /^[a-z]{5,}s$/.test(word) && !/(?:ss|us|is)$/.test(word) ? word.slice(0, -1) : word;

/** "compressing", "merging": the verb behind an -ing word, when the vocabulary knows it. */
const doing = (word: string): string | undefined => {
  const root = /^([a-z]{3,})ing$/.exec(word)?.[1];
  return root && (CANON.get(root) ?? CANON.get(`${root}e`));
};

/** A `{slot}` of a phrase as the mark a value of that kind leaves in a request. */
function slotMark(name: string): string {
  if (/^(?:url|link|href|uri|controlurl|mediaurl)$/i.test(name)) return " @url ";
  if (/^(?:repo|repository)$/i.test(name)) return " @repo ";
  if (/^(?:host|hostname|domain|server)$/i.test(name)) return " @host ";
  if (/(?:path|file|folder|archive|source|srt|local|remote)$/i.test(name)) return " @path ";
  if (/^(?:cve|ifsc)$/i.test(name)) return ` @${name.toLowerCase()} `;
  return " @x ";
}

/** "volume 60 percent kar do": there the unit only belongs to the number. */
export const barePercent = (text: string): string =>
  text.replace(
    /((?<![\p{L}\p{M}\p{N}_.])\d[\d.]*)\s*(?:%|percent|pratishat|प्रतिशत)(?=\s*(?:$|[.!।](?:\s|$)|kar|कर|set))/giu,
    "$1",
  );

/** Quoted text, links, paths, hosts, colours and numbers as marks, the rest as said. */
function marked(text: string): string {
  // "~pdf" is what the name of a file says about it: a help when a phrase speaks of a pdf, never a word left over.
  const pathMark = (path: string) => {
    const kind = kindOfPath(path);
    return kind ? ` @path ~${kind} ` : " @path ";
  };
  return barePercent(text)
    .replace(/\{([a-z_][\w]*)\}/gi, (_m, name: string) => slotMark(name))
    .replace(QUOTED_RE, (_m, a, b, c, d) => {
      const inner = String(a ?? b ?? c ?? d);
      return /^[A-Za-z]:\\|^[~.]?\/\S/.test(inner) ? pathMark(inner) : " @x ";
    })
    .replace(URL_RE, " @url ")
    .replace(REPO_FILE_RE, " @repo ")
    .replace(WIN_PATH_RE, (m) => `${pathMark(winPath(m))}${m.slice(winPath(m).length)}`)
    .replace(UNIX_PATH_RE, (_m, path: string) => pathMark(path))
    .replace(FILE_RE, pathMark)
    .replace(RELATIVE_FOLDER_RE, " @path ")
    .replace(COLOR_RE, " @color ")
    .replace(CVE_RE, " @cve ")
    .replace(IFSC_RE, " @ifsc ")
    .replace(REPO_RE, " @repo ")
    .replace(HOST_RE, " @host ")
    .replace(/(?<![\p{L}\p{M}\p{N}_])\d[\d,.:x×]*/gu, " @n ");
}

const tokenCache = new Map<string, string[]>();

/** The words that carry meaning, each in its one shared form, once each. */
export function meaningWords(text: string): string[] {
  const key = String(text ?? "").slice(0, 2000);
  const held = tokenCache.get(key);
  if (held) return held;
  let folded = foldScript(marked(key))
    .replace(/[^\p{L}\p{M}\p{N}@~%+#'-]+/gu, " ")
    .trim();
  for (const [re, token] of JOINED) folded = folded.replace(re, token);
  const out: string[] = [];
  for (const part of folded.split(/[\s-]+/)) {
    const raw = part.replace(/^'+|'s$|'+$/g, "");
    if (!raw || FILLER.has(raw)) continue;
    const word =
      CANON.get(raw) ?? CANON.get(stem(raw)) ?? doing(raw) ?? BY_SOUND.get(sound(raw)) ?? stem(raw);
    if (!out.includes(word)) out.push(word);
  }
  // A volume that is made slow or fast is turned down or up.
  if (out.includes("volume") || out.includes("brightness")) {
    for (let i = out.length - 1; i >= 0; i -= 1)
      if (/^(?:bahut|bohot|bahot|very|too|low|loud|high|बहुत)$/.test(out[i]!)) out.splice(i, 1);
    for (const [said, meant] of [
      ["slow", "smaller"],
      ["speed", "louder"],
    ] as const) {
      const at = out.indexOf(said);
      if (at < 0) continue;
      if (out.includes(meant)) out.splice(at, 1);
      else out[at] = meant;
    }
  }
  // A kind the words name themselves needs no hint from the file.
  for (let i = out.length - 1; i >= 0; i -= 1)
    if (out[i]!.startsWith("~") && out.includes(out[i]!.slice(1))) out.splice(i, 1);
  if (tokenCache.size > 6000) tokenCache.clear();
  tokenCache.set(key, out);
  return out;
}

/** The verbs that change something. A reading action that does not know the verb said is not what was meant. */
export const CHANGE_WORDS: ReadonlySet<string> = new Set(
  "delete stop switchon uninstall install convert smaller louder merge rotate trim move copy rename shutdown send put".split(
    " ",
  ),
);

/** Words that are an order or a small word, never the name of a thing ("band", "list", "karo"). */
export const isCommandWord = (word: string): boolean => {
  const folded = foldScript(word);
  return FILLER.has(folded) || ORDERS.has(CANON.get(folded) ?? "");
};
const ORDERS = new Set(
  "show make open run stop switchon delete clean search put write read send check save update install".split(
    " ",
  ),
);

/** When something happened says little about what is asked ("why did my pc restart last night"). */
const TIME_OF_DAY = new Set(
  "night morning evening afternoon yesterday tonight subah shaam sham raat dopahar सुबह शाम रात दोपहर".split(
    " ",
  ),
);

export type PhraseRow = { words: string[]; free: boolean };

/**
 * How closely a request says one action's phrases, how much of the request the action knows at all, and the largest
 * part of one phrase that is said ("matlab" is all of "{word} ka matlab").
 */
export type Likeness = { alike: number; covered: number; touched: number };

/** What the phrases of a whole catalogue say, and how rare each word is among its actions. */
export class PhraseBook<K> {
  private rows = new Map<K, { phrases: PhraseRow[]; about: Set<string> }>();
  private seenIn = new Map<string, number>();
  private byWord = new Map<string, Set<K>>();
  private asValue = new Map<string, Set<K>>();

  /** `values` are the words an argument of the action can be ("sha256", "km"): they find it, but say little alone. */
  add(key: K, phrases: string[], about: string, values = ""): void {
    const rows = phrases.map((phrase) => {
      const all = meaningWords(phrase);
      return { words: all.filter((word) => word !== "@x"), free: all.includes("@x") };
    });
    const said = meaningWords(values);
    const vocabulary = new Set([
      ...rows.flatMap((row) => row.words),
      ...meaningWords(about),
      ...said,
    ]);
    this.rows.set(key, { phrases: rows, about: vocabulary });
    for (const word of new Set(rows.flatMap((row) => row.words))) {
      this.seenIn.set(word, (this.seenIn.get(word) ?? 0) + 1);
      const held = this.byWord.get(word);
      if (held) held.add(key);
      else this.byWord.set(word, new Set([key]));
    }
    for (const word of said) {
      const held = this.asValue.get(word);
      if (held) held.add(key);
      else this.asValue.set(word, new Set([key]));
    }
  }

  /** The actions that share at least one word with the request. */
  near(words: string[]): Set<K> {
    const out = new Set<K>();
    for (const word of words) {
      for (const key of this.byWord.get(word.replace("~", "")) ?? []) out.add(key);
      for (const key of this.asValue.get(word) ?? []) out.add(key);
    }
    return out;
  }

  /** Does the action speak of this word anywhere (its phrases, name, summary or keywords)? */
  knows(key: K, word: string): boolean {
    return this.rows.get(key)?.about.has(word) ?? false;
  }

  /** Is this word in one of the action's own phrases? */
  says(key: K, word: string): boolean {
    return this.rows.get(key)?.phrases.some((row) => row.words.includes(word)) ?? false;
  }

  /** A word in one action says more than a word in forty; a typed mark says little. */
  weight(word: string): number {
    if (word.startsWith("@"))
      return /^@(?:cve|ifsc)$/.test(word) ? 2 : /^@(?:url|repo|color)$/.test(word) ? 0.8 : 0.45;
    if (TIME_OF_DAY.has(word)) return 0.6;
    const seen = this.seenIn.get(word);
    if (!seen) return 1.6;
    return Math.max(0.35, Math.log((this.rows.size + 8) / seen) / 2);
  }

  /** How closely the request says one of the action's phrases, 0 to 1: both sides must be covered. */
  likeness(words: string[], key: K): Likeness {
    const entry = this.rows.get(key);
    if (!entry || !words.length) return { alike: 0, covered: 0, touched: 0 };
    const hints = new Set(
      words.filter((word) => word.startsWith("~")).map((word) => word.slice(1)),
    );
    words = words.filter((word) => !word.startsWith("~"));
    const said = new Set(words);
    // "open wikipedia.org": an address said without its https is a link too.
    if (said.has("@host")) said.add("@url");
    let total = 0;
    let known = 0;
    for (const word of words) {
      const w = this.weight(word);
      total += w;
      if (entry.about.has(word) || word.startsWith("@")) known += w;
    }
    let best = 0;
    let open = false;
    let touched = words.some((word) => this.asValue.get(word)?.has(key)) ? 0.7 : 0;
    for (const row of entry.phrases) {
      if (!row.words.length) continue;
      // "Open wikipedia.org" gives a link where the phrase wants a file: that phrase is about something else.
      if (row.words.includes("@path") && !said.has("@path") && said.has("@url")) continue;
      let want = 0;
      let hit = 0;
      let real = 0;
      let hinted = 0;
      for (const word of row.words) {
        const w = this.weight(word);
        want += w;
        if (said.has(word) || hints.has(word)) {
          hit += w;
          if (!said.has(word)) hinted += w;
          // "Show" alone is in every toolkit: it is no word of this one.
          if (!word.startsWith("@") ? w >= 0.7 : w > 1) real += 1;
        }
      }
      if (real) touched = Math.max(touched, hit / want);
      else if (hit === want) touched = Math.max(touched, 0.7);
      // One word next to a free slot ("define {word}") is read by the template, never by likeness.
      // A word only this action has says enough by itself ('bibtex of "Deep Residual Learning"').
      const rare =
        row.free &&
        real === 1 &&
        words.some((w) => w.startsWith("@")) &&
        words.every((w) => w.startsWith("@") || row.words.includes(w)) &&
        row.words.some((w) => said.has(w) && this.weight(w) >= 2.8);
      if (!real || (row.free && real < 2 && !rare)) continue;
      let around = total + hinted;
      // Words no phrase knows are the value of a free slot, when the phrase has one.
      if (row.free)
        for (const word of words) if (!this.seenIn.has(word)) around -= this.weight(word) * 0.4;
      const recall = hit / want;
      const precision = Math.min(
        1,
        (0.7 * hit + 0.3 * Math.max(hit, known)) / Math.max(around, hit),
      );
      const score = (2 * recall * precision) / (recall + precision || 1);
      // A phrase of one word ("mute", "ye bhool jao") says too little to be certain by that word alone.
      const worth = Math.min(row.words.length > 1 ? 1 : rare ? 0.7 : 0.55, score);
      // One word where the phrase also wants a file or a link ("zip it") is a mention, not that phrase.
      const mention =
        words.length === 1 &&
        hit < want &&
        !words[0]!.startsWith("@") &&
        row.words.some((w) => w.startsWith("@"));
      best = Math.max(best, mention ? Math.min(worth, 0.55) : worth);
      open ||= row.free && worth >= 0.5;
    }
    // The words no action knows are what the free slot of that phrase holds ("is the password hunter2 strong").
    if (open)
      for (const word of words)
        if (!this.seenIn.has(word) && !entry.about.has(word) && !word.startsWith("@"))
          known += this.weight(word) * 0.5;
    return { alike: best, covered: total ? known / total : 0, touched };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The shape of a request

/**
 * What the owner asks, apart from the text he pasted with it: everything up to the first line break or the first
 * colon that is followed by a space. A quoted text stays in place (it is one word of the command).
 */
export function commandPart(prompt: string): { command: string; content: string } {
  const text = String(prompt ?? "").trim();
  const held: string[] = [];
  const masked = text.replace(QUOTED_RE, (m) => {
    held.push(m);
    return `\uE000${held.length - 1}\uE000`;
  });
  const restore = (part: string) =>
    part.replace(/\uE000(\d+)\uE000/g, (_m, i: string) => held[Number(i)] ?? "");
  const cut = /\r?\n|(?<=\S):\s+(?=\S)/.exec(masked);
  if (!cut || cut.index === 0) return { command: restore(masked), content: "" };
  return {
    command: restore(masked.slice(0, cut.index)).trim(),
    content: restore(masked.slice(cut.index + cut[0].length)).trim(),
  };
}

/** Longer than this, the words before the first line break are a pasted text, not a request to match with a toolkit. */
export const MAX_COMMAND = 1000;

/** The steps of a request: only the command part is split, a quoted text is never cut, pasted text goes to the last step. */
export function requestSteps(prompt: string): string[] {
  const { command, content } = commandPart(prompt);
  if (command.length > MAX_COMMAND) return [String(prompt ?? "")];
  const held: string[] = [];
  const masked = command.replace(QUOTED_RE, (m) => {
    held.push(m);
    return `\uE000${held.length - 1}\uE000`;
  });
  const steps = splitConnected(masked).map((step) =>
    step.text.replace(/\uE000(\d+)\uE000/g, (_m, i: string) => held[Number(i)] ?? ""),
  );
  if (steps.length < 2) return [String(prompt ?? "")];
  if (content) steps[steps.length - 1] = `${steps[steps.length - 1]}: ${content}`;
  return steps;
}

const EDGE = String.raw`(?<![\p{L}\p{M}\p{N}])`;
const TAIL = String.raw`(?![\p{L}\p{M}\p{N}])`;
const wordRe = (list: string) => new RegExp(`${EDGE}(?:${list})${TAIL}`, "iu");

const NEGATED = wordRe(
  "don'?t|do not|never|not|without|stop asking|stop saying|no need|mat|na (?:kar\\S*|hata\\S*|mita\\S*)|ना (?:कर\\S*|हटा\\S*)|nahi|nahin|nhi|मत|नहीं|नही|avoid|instead of|already",
);
const UNSURE = wordRe(
  "galat (?:jawab|answer|bola|bataya)|wrong answer|think about|think of|imagine|suppose|is it (?:ok|okay|fine|good|bad|right|wrong) to|socho|soch lo|सोचो|if|agar|अगर|should|might|maybe|shayad|शायद|would have|supposed|someday|used to|wish|chahiye tha|yesterday|because|when i|jab",
);
const ASKS_HOW = wordRe(
  "keep (?:a|my|our|this) secret|how do|how to|how can|how does|kaise|kaisi|कैसे|why|kyun|kyu|kyon|क्यों|क्यूं",
);
const QUESTION_LEAD =
  /^(?:friday[\s,]+)?(?:what|who|when|where|which|how|is(?! \S+ (?:ka|ki|ke|ko|me|mein|se|par)\s)|are|am|was|were|does|did|do|has|have|may|kya|kaun\S*|kab|kahan|kitn\S*|क्या|कौन\S*|कब|कहां|कहाँ|कितन\S*)(?=\s|$)/iu;
const POLITE_LEAD =
  /^(?:friday[\s,]+)?(?:(?:can|could|will|would) you|kya (?:tum|aap)|क्या (?:तुम|आप))(?=\s|$)/iu;
const SELF_LEAD =
  /^(?:friday[\s,]+)?(?:(?:what|who|how|where|why) are you|(?:can|could|will|would) you (?:be|stop|ever|just)|you(?:['’]?re| are| never| always)|tum (?:kya|kaun|kaise|kaisi|kab|kahan|kitn\S*)|i(?!['’]?(?:d| would) like (?:you to|a|an)| want (?:you to|a|an) )|i['’]\S+|we|he|she|they|(?:my|the)(?: \S+){1,3} (?:is|was|are|were|has|had|did|will)|main|maine|mein|humne|usne|unhone|मैं|मैंने|हमने|उसने)(?=\s|$)/iu;

/** What someone else said ("rahul bola ki recycle bin khali karo", "the page says: ..."): his words, no order. */
const QUOTES_SOMEONE =
  /^(?:friday[\s,]+)?(?!(?:i|maine|मैंने)\s)(?:\S+\s+){1,4}(?:bol[aie]|kah[aie]|kehta|kehti|said|says|told|asked|wrote|reads|बोला|बोली|बोले|कहा|कहता|कहती)(?=[\s,:]|$)/iu;

/** A poem, a song or a story to be made up: that is FRIDAY's own writing, no toolkit's. */
const MADE_UP =
  /(?:^|\s)(?:write|compose|sing|tell|make up|likh\S*|suna\S*|लिख\S*|सुना\S*)(?=\s|$).*(?:^|\s)(?:poem|song|story|essay|joke|lyrics|love letter|kavita|kahani|shayari|chutkula|nibandh|कविता|कहानी|शायरी|चुटकुला|निबंध)(?=\s|$)|(?:^|\s)(?:kavita|kahani|shayari|chutkula|nibandh|कविता|कहानी|शायरी|चुटकुला|निबंध)(?=\s).*(?:likh|suna|लिख|सुना)/iu;

/** What someone does or did, told as a fact ("mera dost mutual fund bechta hai"), and nothing asked. */
const TOLD =
  /(?:^|\s)\S{2,}(?:ta|ti|te|ता|ती|ते)\s+(?:hai|hain|tha|thi|the|hu|hoon|है|हैं|था|थी|थे|हूं|हूँ)\s*[.!।]*$/iu;
const ASKS =
  /(?:^|\s)(?:likh\S*|bhej\S*|bol\S*|note|लिख\S*|भेज\S*|kya|kaun\S*|kis\S*|kitn\S*|kab|kahan|kais[aei]|क्या|किस\S*|कौन\S*|कितन\S*|कब|कहां|कहाँ|कैस\S*)(?=\s|$)|[?？]/iu;

/** "Mausam suhana hai aaj": something is said to be so, and nothing is asked or wanted ("yaad dilana hai" wants). */
const STATED =
  /(?:^|\s)(?!(?:kar|dekh|sun|jaa?|le|de|bana|likh|padh|bhej|khel|rakh|lag[a]?|dila|hata|khol|chala|jod|nikal|ho)n[aei]\s|\S*[\u0900-\u097F]न[ाीे]\s)\S+\s+(?:hai|hain|है|हैं)(?:\s+(?:aaj|yaar|na|abhi|आज|यार))?\s*[.!।]*$/iu;
export const statesSomething = (command: string): boolean =>
  STATED.test(command) && !ASKS.test(command);

/** The phrase itself tells what the owner did ("i spent {text}"), so that is how he orders it. */
export const phraseTells = (phrase: string): boolean => /^(?:i|maine|मैंने)\s/iu.test(phrase);

/**
 * The phrase itself refuses something ("do not let the pc sleep") or speaks of what was said ("write down what is said
 * in {path}"), so that is how the owner says it.
 */
export const phraseRefuses = (phrase: string): boolean =>
  NEGATED.test(foldScript(phrase)) || QUOTES_SOMEONE.test(phrase);

/** The line says not to do something ("break mat yaad dilana"). */
export const refuses = (line: string): boolean => NEGATED.test(foldScript(line));

/** The phrase itself asks something ("which windows are open"), so a question is how the owner says it. */
export const phraseAsks = (phrase: string): boolean =>
  QUESTION_LEAD.test(foldScript(phrase)) ||
  /(?:^|\s)(?:kya|kaun\S*|kitn\S*)(?=\s|$)/iu.test(foldScript(phrase));

/**
 * The request is an order to do something now: not a "do not", not an "if", not a "how do I", not a story about what
 * someone did. `question` says it is put as a question ("which windows are open?"), which only a reading action takes.
 */
export function orderShape(command: string): { order: boolean; question: boolean } {
  const text = command.replace(QUOTED_RE, " @x ").trim();
  if (!text || text.split(/\s+/).length > 40) return { order: false, question: false };
  // "The sound is too low, raise it": the reason stands first, the order behind the comma.
  const last = /,\s*([^,]+)$/.exec(text)?.[1];
  const reason = last !== undefined && CHANGE_WORDS.has(meaningWords(last)[0] ?? "");
  if (
    NEGATED.test(text) ||
    UNSURE.test(text) ||
    ASKS_HOW.test(text) ||
    (SELF_LEAD.test(text) && !reason)
  )
    return { order: false, question: false };
  if (MADE_UP.test(text) || QUOTES_SOMEONE.test(text)) return { order: false, question: false };
  if (TOLD.test(text) && !ASKS.test(text)) return { order: false, question: false };
  const polite = POLITE_LEAD.test(text);
  const question =
    !polite &&
    (QUESTION_LEAD.test(text) ||
      /(?:^|\s)(?:kya|क्या)(?:\s+(?:hai|hain|he|है|हैं))?\s*[?？]?$/iu.test(text));
  return { order: true, question };
}

// ---------------------------------------------------------------------------------------------------------------
// Saying a phrase in other words of the same meaning

/** One way to say a small word of a phrase, and the others that mean the same. */
const SAME: [RegExp, string][] = [
  [/^karo$/, "karo|kar do|kardo|kar dena|kar dijiye|kijiye|karna|kar|कर do|कर दो|कर dijiye|कर"],
  [/^dikhao$/, "dikhao|dikha do|dikhaiye|dikhana|batao|bata do|दिखा do|दिखा दो|बता do"],
  [/^batao$/, "batao|bata do|bataiye|bataiyega|dikhao|bata|बता do|दो|kya hai|kya he"],
  [/^banao$/, "banao|bana do|bana dena|banaiye|bana|बनाओ|बना do|बना दो"],
  [/^बनाओ$/, "बनाओ|बना do|बना दो|बनाइए|banao"],
  [/^kholo$/, "kholo|khol do|kholna|खोल do|open karo"],
  [/^chalao$/, "chalao|chala do|chalana|चलाओ|चला do|run karo"],
  [/^चलाओ$/, "चलाओ|चला do|chalao"],
  [/^lagao$/, "lagao|laga do|lagana|laga dena|set karo|लगा do"],
  [/^padho$/, "padho|padh do|padhna|padh ke sunao|padhke sunao|padh ke batao|पढ़ do"],
  [/^likho$/, "likho|likh do|likh lo|likhna|लिख do"],
  [/^bhejo$/, "bhejo|bhej do|bhejna"],
  [/^hatao$/, "hatao|hata do|hata dena|delete karo|हटाओ|हटा do|हटा दो"],
  [/^हटाओ$/, "हटाओ|हटा do|हटा दो|hatao"],
  [/^nikalo$/, "nikalo|nikal do|nikaalo|nikaal do|निकालो|निकाल do"],
  [/^निकालो$/, "निकालो|निकाल do|nikalo"],
  [/^badlo$/, "badlo|badal do|convert karo|convert kar do|बदलो|बदल do"],
  [/^बदलो$/, "बदलो|बदल do|badlo"],
  [/^dhundo$/, "dhundo|dhoondo|dhundho|dhoondho|dhund do|dhoond do|khojo|search karo|ढूंढो|खोजो"],
  [/^खोजो$/, "खोजो|खोज do|ढूंढो|ढूंढ do|search karo|dhundo"],
  [/^lo$/, "lo|le lo|lena|लो|ले lo"],
  [/^do$/, "do|de do|dena|दो|दे do|dijiye|batao"],
  [/^(?:d(?:iya|iye|i)|दिया)$/, "diya|diye|di|दिया|दिए|दिये|दी"],
  [/^(?:l(?:iya|iye|i)|लिया)$/, "liya|liye|li|लिया|लिए|लिये|ली"],
  [/^(?:rate|price|bhav|भाव|रेट|कीमत)$/, "rate|price|bhav|daam|keemat|kimat|भाव|रेट|दाम|कीमत"],
  [/^(?:was|is)$/, "is|was"],
  [/^(?:spent|paid)$/, "spent|paid"],
  [/^jagana$/, "jagana|jaga dena|jaga do|jagao|utha dena|utha do"],
  [/^(?:hai|hain|है|हैं)$/, "hai|hain|है|हैं"],
  [/^(?:to|into)$/, "to|into"],
  [/^(?:in|of)$/, "in|of|inside|from"],
  [/^(?:matlab|arth|मतलब|अर्थ)$/, "matlab|arth|मतलब|अर्थ"],
  [/^(?:tareekh|date)$/, "tareekh|tarikh|date|तारीख"],
  [/^(?:roko|रोको)$/, "roko|rok do|रोको|रोक do|रोक दो"],
  [/^(?:daalo|डालो)$/, "daalo|daal do|dalo|dal do|डालो|डाल do|डाल दो"],
  [/^(?:rakho|रखो)$/, "rakho|rakh do|rakh dena|रखो|रख do|रख दो"],
  [/^(?:called|named)$/, "called|named"],
  [/^(?:make|create)$/, "make|create"],
  [
    /^(?:kaunsa|kaunsi|konsa|konsi)$/,
    "kaunsa|kaunsi|konsa|konsi|kaun sa|kaun si|कौनसा|कौनसी|कौन सा|कौन सी",
  ],
  [/^jodo$/, "jodo|jod do|जोड़ो|जोड़ do|add karo"],
  // Hindi bends with the word it goes with: "kitna door" and "kitni door", "ka mausam" and "ki hawa" are one form.
  [/^k[aie]$/, "ka|ki|ke|का|की|के|कि"],
  [/^kitn[aie]$/, "kitna|kitni|kitne|कितना|कितनी|कितने"],
  [/^kais[aie]$/, "kaisa|kaisi|kaise|कैसा|कैसी|कैसे"],
  [/^hot[aie]$/, "hota|hoti|hote|होता|होती|होते"],
  [/^rah[aie]$/, "raha|rahi|rahe|रहा|रही|रहे"],
  [/^me$/, "me|mein|mai|में|मे|mei"],
  [/^में$/, "में|मे|me|mein"],
  [/^par$/, "par|pe|पर"],
  [/^पर$/, "पर|पे|par|pe"],
  [/^kya$/, "kya|क्या"],
  [/^pc$/, "pc|computer|laptop|system|machine"],
  [/^apps?$/, "apps?|applications?|programs?"],
  [/^(?:photo|image|picture)s?$/, "photos?|images?|pictures?|pics?"],
  [/^folders?$/, "folders?|directory|directories"],
  [/^(?:net|internet)$/, "internet|net|wifi"],
  [/^(?:yaad|याद)$/, "yaad|याद"],
  [/^dilana$/, "dilana|dila dena|dilao|dila do|दिलाना|दिला dena|दिला do|दिलाओ"],
  [/^दिलाना$/, "दिलाना|दिला dena|दिला do|दिलाओ|dilana"],
];
/** "open karo" is also "open kar do", "open kardo" and "open karna". */
const KARO = ["karo", "kar do", "kardo", "kar dena", "karna", "kar"];
const OPTIONAL = /^(?:the|a|an|my|this|that|these|ye|yeh)$/;

/** The regular expression of one literal word of a phrase: its other forms, and whether it may be left out. */
export function sameWord(word: string, last: boolean): { source: string; optional: boolean } {
  const quote = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const variants = SAME.find(([re]) => re.test(word))?.[1];
  if (!variants) {
    // One or many ("page 3", "pages 3 to 5"): an English word matches with and without its s.
    const root = /^[a-z]{4,}$/.test(word) ? word.replace(/(?<![su])s$/, "") : "";
    return {
      source: root ? `${root}s?` : quote(word),
      optional: OPTIONAL.test(word) && !last,
    };
  }
  const forms = [
    ...new Set(
      variants
        .split("|")
        .flatMap((form) =>
          / karo$/.test(form) ? KARO.map((karo) => form.replace(/karo$/, karo)) : [form],
        )
        .map((form) => foldScript(form)),
    ),
  ];
  return {
    source: `(?:${forms
      .sort((a, b) => b.length - a.length)
      .map((form) => (/[?(]/.test(form) ? form : quote(form)).replace(/\s+/g, "\\s+"))
      .join("|")})`,
    optional: OPTIONAL.test(word) && !last,
  };
}

/** Two-word forms inside a phrase, written as the one word `sameWord` knows ("bana do" → "banao"). */
export function plainForms(phrase: string): string {
  return foldScript(phrase)
    .replace(/(?<!\S)(?:kar do|कर do|kar dena)(?!\S)/g, "karo")
    .replace(/(?<!\S)(?:bana do|बना do)(?!\S)/g, "banao")
    .replace(/(?<!\S)(?:hata do|हटा do)(?!\S)/g, "hatao")
    .replace(/(?<!\S)(?:badal do|बदल do)(?!\S)/g, "badlo")
    .replace(/(?<!\S)(?:le lo|ले lo)(?!\S)/g, "lo")
    .replace(/(?<!\S)(?:dhoondo|dhoondho)(?!\S)/g, "dhundo")
    .replace(/\s+/g, " ")
    .trim();
}

/** A text with its Devanagari command words in Roman, and the way back to the owner's own spelling. */
export type Aligned = { folded: string; original: (start: number, end: number) => string };

let lastAligned: { text: string; value: Aligned } | null = null;

export function aligned(text: string): Aligned {
  if (lastAligned?.text === text) return lastAligned.value;
  const spans: { from: number; to: number; start: number; end: number; same: boolean }[] = [];
  let folded = "";
  for (const match of text.matchAll(/\S+|\s+/g)) {
    const raw = match[0];
    const next = /\S/.test(raw)
      ? raw.replace(/[\u0900-\u097F]+/gu, (word) => foldScript(word))
      : " ";
    spans.push({
      from: folded.length,
      to: folded.length + next.length,
      start: match.index,
      end: match.index + raw.length,
      same: next === raw,
    });
    folded += next;
  }
  const original = (start: number, end: number): string => {
    let out = "";
    for (const span of spans) {
      if (span.to <= start || span.from >= end) continue;
      out += span.same
        ? text.slice(
            span.start + Math.max(0, start - span.from),
            span.end - Math.max(0, span.to - end),
          )
        : text.slice(span.start, span.end);
    }
    return out;
  };
  const value = { folded, original };
  lastAligned = { text, value };
  return value;
}

const EDGE_WORDS = new Set(
  (
    "please pls plz friday hey zara jara abhi now the a an my mera meri mere this ek ki ye yeh is " +
    "ज़रा जरा अभी मेरा मेरी मेरे यह ये कि ko se for me karo kar do bhi"
  ).split(" "),
);

/** The value without the small words around it ("the chrome please" → "chrome"). */
export function trimEdges(value: string): string {
  const parts = value.trim().split(/\s+/);
  while (parts.length > 1 && EDGE_WORDS.has(parts[0]!.toLowerCase())) parts.shift();
  while (parts.length > 1 && EDGE_WORDS.has(parts[parts.length - 1]!.toLowerCase())) parts.pop();
  return parts.join(" ");
}

const TALK_WORDS = wordRe(
  "i|i'm|you|your|he|she|we|they|them|me|my|our|his|her|it|that|this|there|because|going|coming|is|are|was|were|will|would|should|been|feel|think|" +
    "main|mai|mujhe|mera|meri|mere|tum|tumhara|tumhari|aap|hum|hai|hain|tha|thi|raha|rahi|rahe|hoon|मैं|मुझे|तुम|आप|हम|है|हैं|था|थी|रहा|रही",
);
const POINTERS = wordRe(
  "it|this|that|them|these|those|is|isko|usko|ise|use|iska|uska|iske|uske|ye|yeh|wo|woh|इस|इसे|उसे|इसको|उसको|यह|ये|वो|वह",
);

/** The value reads like a piece of talk, not like a name. */
export const readsLikeTalk = (value: string): boolean => TALK_WORDS.test(value);

/** The value only points back at something ("it", "this text", "isko"). */
export function pointsBack(value: string): boolean {
  const rest = foldScript(value)
    .replace(new RegExp(POINTERS.source, "giu"), " ")
    .replace(
      /(?<!\S)(?:the|result|output|text|answer|टेक्स्ट|file|same|jawab|numbers?|lines?|page|link|url|query|sentence|vakya|वाक्य|paragraph|word|message|email|code|ka|ki|ke|ko|se|jawaab|one|all|of|in)(?!\S)/g,
      " ",
    )
    .trim();
  return !rest && value.trim().length > 0;
}
