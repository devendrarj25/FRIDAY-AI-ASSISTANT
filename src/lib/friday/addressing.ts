/**
 * FRIDAY · when a heard line is for her.
 *
 * One deterministic decision. Ambient speech is never a tool call. A name
 * match uses the existing wake-word matcher, then a weekday guard so
 * "Friday" as a day does not start a turn. No cloud call.
 */

import { eotHoldFrames } from "./voice-engine/endpoint-calibration";
import { isSelfEchoTranscript, matchWakeWord, normalizeTranscript } from "./wake-word";

export type AddressMode = "name-only" | "conversation" | "meant-for-me";

export type AddressTag = "addressed" | "ambient" | "self";

export type AddressDecision = {
  tag: AddressTag;
  answer: boolean;
  reason: string;
  confidence: number;
  /** False unless she is actually answering. Ambient speech cannot start a tool. */
  tools: boolean;
  closeFollowUp: boolean;
};

const DISMISS =
  /^(?:rehne do|rehne do yaar|nothing|nothing else|never mind|nevermind|chhodo|chodo|chod do|cancel|bas|enough|रहने दो|कुछ नहीं|छोड़ो|छोड़ दो|बस)$/i;

const OTHER_PERSON =
  /^(?:hey |hi |ok |okay )?(?:alex|mom|dad|mummy|papa|bhai|didi|sir|maam|dude)\b(?! (?:ko|ke|ki|ka|se)\b)|\b(tell|ask|bolo)\s+(him|her|them|usko|unko)\b/i;

/** Speech about what somebody else said or did: a story, not a request. */
const REPORTED =
  /\b(?:he|she|they|usne|isne|unhone|unho ne|wo|woh|vo)\s+(?:said|says|told|asked|was saying|were saying|bola|bolta|kaha|kehta|keh raha|keh rahi|bata raha|puchh raha)\b|\b(?:he|she|they) (?:said|told)\b|\bmujhe (?:bola|kaha|bataya)\b|\bsaid that\b|\btold me\b/i;

/** Someone saying what they themselves will do or plan: not an order to her. */
const OWN_PLAN =
  /\b(?:main|mai|hum|we|i)\b[^.?!]{0,40}\b(?:karunga|karungi|karenge|kholunga|dekhunga|dekhungi|jaunga|jaungi|will|going to|gonna|plan(?:ning)? to|wanted to|chahta tha|chahti thi|soch raha|soch rahi)\b/i;

/** A short answer or reaction that fits right after she spoke. */
const REPLY_WORD =
  /^(?:(?:yes|yeah|yep|no|nope|ok(?:ay)?|sure|fine|right|exactly|correct|haan|han|ha|nahi|nahin|na|theek hai|thik hai|achha|accha|sahi|bilkul|zaroor|ji|ji haan|thanks|thank you|shukriya|dhanyavaad)\b|(?:हाँ|हां|नहीं|नही|जी|ठीक है|अच्छा|सही|बिल्कुल|बिलकुल|ज़रूर|जरूर|ओके|थैंक्स|शुक्रिया|धन्यवाद)(?=$|[^\p{L}\p{M}]))/iu;

/** A request said as an order at the start of the line: "make it shorter", "send it to Ravi". */
const IMPERATIVE =
  /^(?:please\s+|ok(?:ay)?\s+|and\s+|now\s+|also\s+)*(?:make|give|tell|call|find|search|write|create|delete|remove|move|copy|add|change|turn|switch|increase|decrease|undo|redo|summari[sz]e|translate|explain|repeat|continue|go|do|try|use|save|print|share|email|text|message|read|show|play|pause|resume|mute|unmute|lock|close|open)\b/i;

/** Between two words, in Roman and in Devanagari letters alike. */
const FROM = "(?:^|[^\\p{L}\\p{M}])";
const TO = "(?=$|[^\\p{L}\\p{M}])";

/**
 * A Hindi order ends in its verb, however long the line is: "kal subah saat baje ka alarm laga do", "मुझे शाम को दूध
 * लाने की याद दिलाना". The ear writes Hindi in Devanagari, so both spellings stand here. Verbs that move people about a
 * room ("aa jao", "baith jao", "khao") are no orders to her and are left out.
 */
const HINDI_ORDER = new RegExp(
  `${FROM}(?:do|dena|dijiye|dijiyega|de do|karo|karna|kijiye|kar|batao|batana|bataiye|bata|sunao|sunana|dikhao|dikhana|` +
    "lagao|lagana|chalao|chalana|kholo|kholna|bhejo|bhejna|likho|likhna|dhundo|dhoondo|dhoondho|dilao|dilana|dila|" +
    "padho|samjhao|rakhna|roko|hatao|banao|banana|milao|" +
    "दो|देना|दीजिए|दीजिये|दे|करो|करना|कीजिए|कर|बताओ|बताना|बताइए|बता|सुनाओ|सुनाना|दिखाओ|दिखाना|लगाओ|लगाना|चलाओ|चलाना|" +
    "खोलो|खोलना|भेजो|भेजना|लिखो|लिखना|ढूंढो|ढूँढो|दिलाओ|दिलाना|दिला|पढ़ो|पढो|समझाओ|रखना|रोको|हटाओ|बनाओ|बनाना|मिलाओ)" +
    "(?:[ ,]+(?:na|naa|please|plz|yaar|zara|jaldi|abhi|friday|ना|न|प्लीज|प्लीज़|यार|ज़रा|जरा|जल्दी|अभी|फ्राइडे))*[ .!?।]*$",
  "iu",
);

/** A Hindi question word anywhere ("aaj chhutti hai kya", "कितना है"). English ones stand in `DIRECTED`. */
const HINDI_QUESTION = new RegExp(
  `${FROM}(?:kya|kaun|kaunsa|kaunsi|kab|kahan|kaha|kyon|kyun|kyu|kaise|kaisa|kaisi|kitna|kitne|kitni|kis|kiska|kiski|` +
    `क्या|कौन|कौनसा|कौनसी|कब|कहाँ|कहां|क्यों|कैसे|कैसा|कैसी|कितना|कितने|कितनी|किस|किसका|किसकी)${TO}`,
  "iu",
);

/** An English question that opens with its question word or verb ("where is the nearest pharmacy", "is it raining"). */
const ENGLISH_QUESTION =
  /^(?:(?:and|so|ok|okay|hey|please|then|but) )*(?:what|whats|who|whos|whose|which|where|wheres|when|why|how|hows|is|are|was|were|do|does|did|can|could|will|would|should|shall|may|has|have)\b/i;

/** He speaks of himself right after she spoke ("I was thinking maybe …", "mera number hai …"): that is said to her. */
const FIRST_PERSON = new RegExp(
  `${FROM}(?:i|i'm|im|my|me|we|mujhe|mujhko|mera|meri|mere|humein|hame|humara|hamara|मुझे|मुझको|मेरा|मेरी|मेरे|हमें|हमारा|हमारी)${TO}`,
  "iu",
);

const SECOND_PERSON =
  /(?:^|[^\p{L}\p{M}])(?:you|your|yours|tum|tumhe|tumhara|tumhari|tumse|tu|tujhe|tujhse|tera|teri|aap|aapko|aapka|aapki|aapse|friday|तुम|तुम्हें|तुम्हारा|तुम्हारी|तुमसे|आप|आपको|आपका|आपकी|आपसे|तू|तुझे|तेरा|तेरी)(?=$|[^\p{L}\p{M}])/iu;

/**
 * A social line said to her (thanks, love, how are you, good night): short, warm and plainly hers inside the window.
 * Matched anywhere in a line of at most ten words.
 */
const SOCIAL =
  /(?:^|[^\p{L}\p{M}])(?:love you|miss you|how are you|how r you|how are u|good (?:night|morning|evening|afternoon)|kaise ho|kaisi ho|kaise hain|kaisi hain|kya haal|kya hal|shukriya|thanks|thank you|bahut (?:acha|achha|accha|badiya|badhiya)|well done|good job|great job|sorry|maaf karna|suno|aur batao|aur sunao|सुनो|कैसी हो|कैसे हो|धन्यवाद|शुक्रिया|और बताओ)(?=$|[^\p{L}\p{M}])/iu;

/** Someone else's name or kin word ("mom", "bhai", "मम्मी"). */
const OTHER_ADDRESSEE_WORD =
  /^(?:mom|mum|mummy|mumma|mama|maa|dad|daddy|papa|bhai|bhaiya|didi|beta|bro|dude|sir|maam|madam|uncle|aunty|alex|मम्मी|पापा|भाई|दीदी|बेटा)$/i;
/** Words before a person that make the person the object of an order to her ("send it to mom", "call dad"). */
const OBJECT_BEFORE = /^(?:to|call|message|text|email|mail|ping|remind|tell|ask|for|with|about)$/i;
/** Hindi case markers after a person that make the person the object or topic ("mummy ko", "papa ka", "भाई से"). */
const OBJECT_AFTER = /^(?:ko|ke|ki|ka|se|को|के|की|का|से)$/i;

/**
 * Someone else spoken to in the line ("ok bye mom talk to you later", "bhai tum kab aaoge", "haan maa aa raha hoon"):
 * its "you" is that person, not her. A person who is the object of an order to her ("send it to mom", "remind me to
 * call dad", "papa ka number") is not spoken to.
 */
function speaksToSomeoneElse(norm: string): boolean {
  const tokens = norm.split(" ").filter(Boolean);
  return tokens.some(
    (token, index) =>
      OTHER_ADDRESSEE_WORD.test(token) &&
      !OBJECT_BEFORE.test(tokens[index - 1] ?? "") &&
      !OBJECT_AFTER.test(tokens[index + 1] ?? ""),
  );
}

/**
 * Signs that a short line belongs to somebody else's conversation: talk about a third person, or a past-tense story.
 * A short line in the window without one of these is taken as said to her.
 */
const THIRD_PERSON =
  /\b(?:he|she|they|him|them|his|their|uska|uski|uske|unka|unki|unke|usko|unko|unhe|wo|woh|vo|ye log|everybody|everyone|someone|somebody|was|were|yesterday|tha|thi)\b|(?:^|\s)(?:वो|वह|उसने|उसको|उन्होंने|था|थी)(?=$|\s)/i;

/** Somebody else the line is about. A past tense alone ("I was thinking", "ek baat poochni thi") is his own story. */
const SOMEBODY =
  /\b(?:he|she|they|him|them|his|their|usne|uska|uski|uske|unka|unki|unke|unhone|usko|unko|unhe|wo|woh|vo|ye log|everybody|everyone|someone|somebody)\b|(?:^|\s)(?:वो|वह|उसने|उसको|उसका|उसकी|उसके|उन्होंने|उनका|उनकी|उनको)(?=$|\s)/i;

const CORRECTION =
  /\b(?:no no|not that|wrong|actually|instead|i meant|i mean|galat|nahi nahi|maine kaha|mera matlab)\b/i;

const WEEKDAY =
  /\b(?:on|this|next|last|every|coming|until|by|before|after)\s+friday\b|\bfriday\s+(?:morning|evening|night|afternoon|week|ko|ke|ki|par|pe|tak)\b|\bsee you\b[^.?]{0,24}\bfriday\b|\bfriday ko\b|\b(?:it s|its|it is|is|was|today|tomorrow|happy|thank god it s)\s+friday\b|\bfriday s\b|\btgif\b/i;

const DIRECTED =
  /\b(open|close|set|remind|show|play|stop|start|turn|send|read|check|batao|bata|karo|kholo|band|sunao|yaad|schedule|kal|aaj|what|who|why|how|when|kya|kaun|kyun|kab)\b/i;

export function normalizeAddressMode(value: unknown): AddressMode {
  if (value === "name-only" || value === "meant-for-me" || value === "conversation") return value;
  return "conversation";
}

function named(text: string, wakeWord: string): boolean {
  return matchWakeWord(text, wakeWord).matched;
}

function weekdayOnly(text: string, wakeWord: string): boolean {
  if (!named(text, wakeWord)) return false;
  const norm = normalizeTranscript(text);
  if (!WEEKDAY.test(norm)) return false;
  const tokens = norm.split(" ").filter(Boolean);
  const index = tokens.findIndex((token) => matchWakeWord(token, wakeWord).matched);
  const previous = tokens[index - 1] ?? "";
  const next = tokens[index + 1] ?? "";
  if (previous === "hey" || previous === "ok" || previous === "okay" || next === "ji") return false;
  if (index === 0 && DIRECTED.test(tokens.slice(1).join(" "))) return false;
  return true;
}

function directedScore(text: string): number {
  const norm = normalizeTranscript(text);
  if (!norm) return 0;
  let score = 0.35;
  if (DIRECTED.test(norm)) score += 0.4;
  if (/\b(you|your|tum|tumhe|aap|aapka|teri|tera)\b/i.test(norm)) score += 0.15;
  if (/[?？]/.test(text)) score += 0.1;
  return Math.min(0.95, score);
}

const STOP = new Set(
  "this that with from have will what when where which about there their your then than they them were been into just also only very kya hai tha thi hain karo kiya".split(
    " ",
  ),
);

function contentWords(text: string): Set<string> {
  return new Set(
    normalizeTranscript(text)
      .split(" ")
      .filter((word) => word.length >= 4 && !STOP.has(word)),
  );
}

/** Talk about her, or about the work she just did, without her name. */
const ABOUT_HER = /\b(she|her|usne|isne|unhone|assistant|tumne|aapne)\b/i;

export function aboutHerWork(text: string, recentWork = ""): { score: number; work: boolean } {
  const heard = contentWords(text);
  const work = contentWords(recentWork);
  let shared = 0;
  for (const word of heard) if (work.has(word)) shared += 1;
  const onWork = shared >= 2;
  const score = (onWork ? 0.4 : 0) + (ABOUT_HER.test(normalizeTranscript(text)) ? 0.15 : 0);
  return { score, work: onWork };
}

/**
 * Does a line heard inside the follow-up window belong to the talk she is in? Anything said
 * after she spoke used to count, so the TV, a call, or a person across the room could start a
 * task. Now it must answer her, continue her topic, correct her, or be plainly directed at her.
 */
export function followUpFits(input: { text: string; lastSpoken?: string; recentWork?: string }): {
  fits: boolean;
  reason: string;
} {
  const norm = normalizeTranscript(input.text);
  if (!norm) return { fits: false, reason: "empty" };
  const words = norm.split(" ").filter(Boolean);
  if (REPORTED.test(input.text)) return { fits: false, reason: "about-someone-else" };
  if (OWN_PLAN.test(norm) && !SECOND_PERSON.test(norm)) {
    return { fits: false, reason: "own-plan" };
  }
  if (OTHER_PERSON.test(norm)) return { fits: false, reason: "other-person" };
  // Another person spoken to anywhere ("ok bye mom talk to you later", "haan maa aa raha hoon"): the "you" or the
  // "haan" in it is for that person, not her. An order to her that names someone ("call mom", "send it to mom",
  // "remind me to call dad") is still hers.
  if (speaksToSomeoneElse(norm) && !IMPERATIVE.test(norm))
    return { fits: false, reason: "other-person" };
  if (CORRECTION.test(norm)) return { fits: true, reason: "correction" };
  if (words.length <= 6 && REPLY_WORD.test(norm)) return { fits: true, reason: "reply" };
  const askedBack = /[?？]|\b(?:kya|batao|bataiye|chahiye|chahte|want|should|shall)\b/i.test(
    input.lastSpoken || "",
  );
  if (askedBack && words.length <= 8) return { fits: true, reason: "answers-her-question" };
  if (IMPERATIVE.test(norm)) return { fits: true, reason: "imperative" };
  if (directedScore(input.text) >= 0.75) return { fits: true, reason: "directed" };
  // The same subject as the last thing she said or did: a word of five letters or more in common.
  const heard = [...contentWords(input.text)].filter((word) => word.length >= 5);
  const before = contentWords(`${input.recentWork || ""} ${input.lastSpoken || ""}`);
  // Talk that runs on is the room's, whatever word of it fell before, unless he speaks of himself or to her in it.
  const his = words.length <= 24 || FIRST_PERSON.test(norm) || SECOND_PERSON.test(norm);
  if (his && heard.some((word) => before.has(word))) return { fits: true, reason: "same-topic" };
  // Short owner speech inside the window is a reply to her unless it is plainly another conversation: a social line
  // ("i love you", "tum kaisi ho", "thank you so much"), a line said to "you", or any short line with no third person
  // and no story in it. Every refusal above (reported speech, own plan, another person by name) still wins, and a
  // line that sounds like her own voice was already refused before this (decideAddressing, self-echo).
  if (words.length <= 10 && SOCIAL.test(norm)) return { fits: true, reason: "social" };
  if (words.length <= 10 && SECOND_PERSON.test(norm))
    return { fits: true, reason: "second-person" };
  if (words.length <= 6 && !THIRD_PERSON.test(norm))
    return { fits: true, reason: "short-in-window" };
  // Longer lines count when their form says it: a Hindi order or question, or what he says of himself. A story about a
  // third person stays the room's.
  if (words.length <= 16 && !SOMEBODY.test(norm)) {
    if (HINDI_ORDER.test(norm)) return { fits: true, reason: "order" };
    if (HINDI_QUESTION.test(norm) || ENGLISH_QUESTION.test(norm))
      return { fits: true, reason: "question" };
    if (FIRST_PERSON.test(norm)) return { fits: true, reason: "about-himself" };
  }
  // A long stretch of talk with no sign it is for her is somebody's conversation, not a request.
  return { fits: false, reason: words.length > 12 ? "long-ambient-talk" : "unrelated" };
}

/**
 * Hands-free after the follow-up window closed: no name is needed, but nothing else says the line is for her, so it has
 * to be a request by its own form: an order, a question or a greeting. Every refusal of the window runs first (a story,
 * his own plan, another person spoken to). Half a sentence, a yes or a statement belongs to the room. Once somebody
 * else is being talked to, a line with "you" in it is theirs, and in a room that talks on (`talk`) her name is needed.
 */
export function standsAsRequest(text: string, roomLines = 0, talk = 3): boolean {
  const norm = normalizeTranscript(text);
  const words = norm.split(" ").filter(Boolean);
  if (words.length < 2 || words.length > 16 || roomLines >= talk) return false;
  const { reason } = followUpFits({ text });
  if (/^(?:empty|about-someone-else|own-plan|other-person)$/.test(reason)) return false;
  if (roomLines > 0 && (SECOND_PERSON.test(norm) || SOCIAL.test(norm))) return false;
  if (words.length <= 10 && SOCIAL.test(norm)) return true;
  if (IMPERATIVE.test(norm)) return true;
  if (SOMEBODY.test(norm) && !SECOND_PERSON.test(norm)) return false;
  return HINDI_ORDER.test(norm) || HINDI_QUESTION.test(norm) || ENGLISH_QUESTION.test(norm);
}

/**
 * The beginning of a thought, by its words: a few words that are no order, question, answer or greeting ("mujhe na",
 * "I was thinking", "aur haan woh"). Asked only when he already speaks on while these words arrive: then the rest
 * belongs to them. A full stop says nothing (the ear sets one after every clip); a question mark does.
 */
export function soundsUnfinished(text: string): boolean {
  const norm = normalizeTranscript(text);
  const words = norm.split(" ").filter(Boolean);
  if (!words.length || words.length > 6 || /[?？]\s*$/.test(text)) return false;
  const whole = [DISMISS, REPLY_WORD, SOCIAL, HINDI_ORDER, HINDI_QUESTION, IMPERATIVE, CORRECTION];
  return !whole.some((form) => form.test(norm)) && directedScore(text) < 0.75;
}

/** The verb a Hindi question ends in, or the question word itself ("kaisa rahega", "chhutti hai kya"). */
const HINDI_QUESTION_END = new RegExp(
  `${FROM}(?:hai|hain|hoon|ho|tha|thi|the|hoga|hogi|rahega|rahegi|aayega|aayegi|jayega|sakta|sakti|sakte|chahiye|kya|` +
    "है|हैं|हूँ|हूं|हो|था|थी|थे|होगा|होगी|रहेगा|रहेगी|आएगा|आएगी|जाएगा|सकता|सकती|सकते|चाहिए|क्या)[ .!?।]*$",
  "iu",
);

/**
 * A whole thing to say by its words: a Hindi order or question that has its verb, a short answer, a greeting, or an
 * English order of at least four words. The end-of-turn model hears tunes and was made on other languages: a Hindi
 * order ("volume thoda kam kar do") scores 0.02, and every one of them waited out the whole pause.
 */
export function soundsWhole(text: string): boolean {
  const norm = normalizeTranscript(text);
  const words = norm.split(" ").filter(Boolean);
  if (!words.length || eotHoldFrames(text) > 0) return false;
  if (DISMISS.test(norm)) return true;
  if (words.length <= 3 && (REPLY_WORD.test(norm) || SOCIAL.test(norm))) return true;
  if (words.length >= 2 && HINDI_ORDER.test(norm)) return true;
  if (words.length >= 3 && HINDI_QUESTION.test(norm) && HINDI_QUESTION_END.test(norm)) return true;
  return words.length >= 4 && IMPERATIVE.test(norm);
}

/**
 * Decide whether this utterance is for FRIDAY.
 * `followUpOpen` is the window after she spoke or acted.
 */
export function decideAddressing(input: {
  text: string;
  mode?: AddressMode;
  wakeWord?: string;
  followUpOpen?: boolean;
  /** Hands-free is on: a request needs no name, also after the window (see `standsAsRequest`). */
  handsFree?: boolean;
  /** Lines heard in the last minute that were for somebody else (a television, a call, a talk in the room). */
  roomLines?: number;
  /**
   * The wake word was just heard by the live wake scorer (the name was said, even if the transcript lacks it). The
   * line then counts as addressed to her, whatever the address mode, unless it is her own echo or a dismissal.
   */
  wakeHeard?: boolean;
  /**
   * She answered a name-only wake ("hey Friday" → "I'm here.") and is waiting for the command inside the awake
   * window: the next line is that command, judged like a heard wake word (her own echo and a dismissal still refuse).
   */
  awaitingCommand?: boolean;
  /**
   * Her name opened a partial of this same clip and the wake guard accepted it. Unlike `wakeHeard` (the live wake
   * scorer), it is judged after the other-person and weekday checks, because the partial only saw the line's start.
   */
  partialWake?: boolean;
  /** The line the echo filter compares against: the last sentence she sounded. */
  lastSpoken?: string;
  /**
   * Her whole last reply (or wake line), which a hold, a backchannel or a failure line does not replace: the follow-up
   * window reads it to know whether she asked something and what the talk is about.
   */
  lastReply?: string;
  recentlySpeaking?: boolean;
  /** She is speaking right now (not only in the short tail after she finished). */
  speaking?: boolean;
  /** What FRIDAY just answered or worked on, for "meant for me" without her name. */
  recentWork?: string;
}): AddressDecision {
  const text = String(input.text || "").trim();
  const mode = input.mode ?? "conversation";
  const wakeWord = input.wakeWord || "friday";
  const norm = normalizeTranscript(text);
  if (
    input.recentlySpeaking &&
    input.lastSpoken &&
    isSelfEchoTranscript(
      text,
      input.lastSpoken,
      input.speaking === undefined ? {} : { speaking: input.speaking },
    )
  ) {
    return {
      tag: "self",
      answer: false,
      reason: "self-voice",
      confidence: 0.9,
      tools: false,
      closeFollowUp: false,
    };
  }
  if (!norm) {
    return {
      tag: "ambient",
      answer: false,
      reason: "empty",
      confidence: 0,
      tools: false,
      closeFollowUp: false,
    };
  }
  if (DISMISS.test(norm)) {
    return {
      tag: "ambient",
      answer: false,
      reason: "dismissed",
      confidence: 0.9,
      tools: false,
      closeFollowUp: true,
    };
  }
  if (input.wakeHeard) {
    return {
      tag: "addressed",
      answer: true,
      reason: "wake-word-heard",
      confidence: 0.9,
      tools: true,
      closeFollowUp: false,
    };
  }
  // The line after a name-only wake is the command she waits for, unless it is plainly said to somebody else in the
  // room ("mummy khana de do"): an order to her that names a person ("mom ko call karo") is still hers.
  if (input.awaitingCommand && !(speaksToSomeoneElse(norm) && !IMPERATIVE.test(norm))) {
    return {
      tag: "addressed",
      answer: true,
      reason: "after-wake",
      confidence: 0.88,
      tools: true,
      closeFollowUp: false,
    };
  }
  if (OTHER_PERSON.test(norm) && !named(text, wakeWord)) {
    return {
      tag: "ambient",
      answer: false,
      reason: "other-person",
      confidence: 0.8,
      tools: false,
      closeFollowUp: false,
    };
  }
  if (named(text, wakeWord) && !weekdayOnly(text, wakeWord)) {
    return {
      tag: "addressed",
      answer: true,
      reason: "name",
      confidence: 0.92,
      tools: true,
      closeFollowUp: false,
    };
  }
  if (weekdayOnly(text, wakeWord)) {
    return {
      tag: "ambient",
      answer: false,
      reason: "weekday",
      confidence: 0.84,
      tools: false,
      closeFollowUp: false,
    };
  }
  // Her name opened a partial of this same clip and the final lost it (the decode dropped or misspelt the name): the
  // early wake stands for this one line. It comes after the other-person and weekday checks, so a partial "Friday…"
  // that ends as "Friday ko meeting hai" stays a weekday.
  if (input.partialWake) {
    return {
      tag: "addressed",
      answer: true,
      reason: "wake-word-partial",
      confidence: 0.86,
      tools: true,
      closeFollowUp: false,
    };
  }
  if (input.followUpOpen && mode !== "name-only") {
    const fit = followUpFits({
      text,
      lastSpoken: [input.lastReply || "", input.lastSpoken || ""].join(" ").trim(),
      recentWork: input.recentWork || "",
    });
    if (fit.fits) {
      return {
        tag: "addressed",
        answer: true,
        reason: "follow-up",
        confidence: 0.8,
        tools: true,
        closeFollowUp: false,
      };
    }
    return {
      tag: "ambient",
      answer: false,
      reason: `follow-up window, not for her (${fit.reason})`,
      confidence: Math.max(0.55, 1 - directedScore(text)),
      tools: false,
      closeFollowUp: false,
    };
  }
  if (input.handsFree && mode !== "name-only" && standsAsRequest(text, input.roomLines ?? 0)) {
    return {
      tag: "addressed",
      answer: true,
      reason: "hands-free",
      confidence: 0.74,
      tools: true,
      closeFollowUp: false,
    };
  }
  if (mode === "meant-for-me") {
    const about = aboutHerWork(text, input.recentWork);
    const confidence = Math.min(0.95, directedScore(text) + about.score);
    if (confidence >= 0.72) {
      return {
        tag: "addressed",
        answer: true,
        reason: about.work ? "about-her-work" : about.score > 0 ? "about-her" : "directed",
        confidence,
        tools: true,
        closeFollowUp: false,
      };
    }
    return {
      tag: "ambient",
      answer: false,
      reason: "below-threshold",
      confidence,
      tools: false,
      closeFollowUp: false,
    };
  }
  return {
    tag: "ambient",
    answer: false,
    reason: mode === "name-only" ? "name-required" : "not-addressed",
    confidence: directedScore(text),
    tools: false,
    closeFollowUp: false,
  };
}
