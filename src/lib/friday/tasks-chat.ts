/**
 * FRIDAY · the Tasks page in words
 *
 * What the owner says about his list and about what waits for him, in English, Hinglish and Hindi, answered from the
 * stores the page shows. "… yaad dilana" and "remind me to …", "mark the task X done" and "use the tender
 * checklist" are his own order and are done at once, as a tick on the page is. What waits for a yes is only listed here: the yes itself is the button on the page or the
 * short spoken yes, never a sentence that could come from anywhere.
 */
import { personalDesk } from "./personal-desk";
import { readyListOf, startReadyList } from "./ready-lists";
import { readTaskLine, repeatWords } from "./task-words";
import { decisions, readWaiting } from "./waiting";
import { talkAbout } from "./brain/talk-focus";
import { governance } from "./self/governance";
import { ledger } from "./self/task-ledger";

const REMIND_EN =
  /^(?:please\s+)?(?:remind me (?:to|about)|add (?:a |the )?task\b|add to(?: my)? (?:list|tasks)|todo:)\s+(.+)/i;
/** The thing first, the order last: "kal 5 baje bill bharna yaad dilana", "कल 5 बजे बिल भरना याद दिलाना". */
const REMIND_HI =
  /^(?:(?:mujhe|friday|please|मुझे|फ्राइडे)[\s,]+)*(.{3,}?)\s+(?:(?:ka|ki|ke liye|का|की|के लिए)\s+)?(?:(?:yaad|reminder)\s+(?:dila\s*(?:na|dena|do|dijiye|diyo)|laga(?:o|na|\s*do|\s*dena)|set\s+kar(?:o|\s*do|na))|याद\s+दिला(?:ना|\s*देना|\s*दो|ओ))[.!।]*$/iu;
/** "Yaad dilana ki kal bill bharna hai". */
const REMIND_KI =
  /^(?:(?:mujhe|please|मुझे)\s+)?(?:yaad\s+dila\s*(?:na|dena|do)|याद\s+दिला(?:ना|\s*देना|\s*दो))\s+(?:ki|ke|कि|के)\s+(.{3,})$/iu;
const ASKING = /\?\s*$|^(?:kya|did|do you|have you|क्या)\b/iu;

const WAITING =
  /\b(?:what|which|anything|show|list|kya|kaun|kis|kitne|kitni)\b.{0,40}\b(?:(?:waiting|waits?|pending|needs?|ruka|ruke|atka|baaki|baki)\b.{0,30}\b(?:for |on )?(?:my |mera |meri |mere )?(?:yes|approvals?|permission|haan|manzoori|ijazat)|(?:my |mera |meri |mere )?(?:approvals?|permission|manzoori|ijazat|haan)\b.{0,20}\b(?:waiting|pending|baaki|baki|chahiye|ruka))\b|^(?:show |list )?(?:my )?(?:pending|waiting) approvals?[?.]*$|(?:मेरी|मेरे|किस).{0,20}(?:हाँ|हां|मंज़ूरी|मंजूरी|इजाज़त|इजाजत|अप्रूवल).{0,20}(?:चाहिए|बाकी|बाक़ी|इंतज़ार|इंतजार|पेंडिंग)/iu;
/** "Kuch approve karna hai kya", "koi approval baaki hai". */
const WAITING_HI =
  /^(?:kya\s+)?(?:mujhe\s+)?(?:kuch|koi\s+cheez|kya(?:\s+kya)?)\s+(?:bhi\s+)?(?:approve|manzoor)\s+kar(?:na|ni|ne)\s+(?:hai|baa?ki(?:\s+hai)?)(?:\s+kya)?[?.]*$|^(?:kya\s+)?(?:koi|kitne|kitni)\s+(?:approvals?|manzoori)\s+(?:baa?ki|pending|waiting|ruk[aeiy]+)?\s*(?:hai|hain)(?:\s+kya)?[?.]*$|^(?:कुछ|कोई)\s+(?:अप्रूव|मंज़ूर|मंजूर)\s+करना\s+है(?:\s+क्या)?[?।]*$/iu;
/** A yes or a no to all of them at once: never taken from a sentence. */
const DECIDE_ALL =
  /^(?:please\s+)?(?:approve|allow|accept|reject|deny|refuse)\s+(?:all|everything|all\s+of\s+(?:them|it)|all\s+(?:the\s+)?(?:approvals|requests))[.!]*$|^(?:sab|saare|sabhi|sab\s+kuch)\s+(?:ko\s+)?(?:approve|reject|allow|manzoor|deny)\s+kar\s*(?:o|do|dena)[.!]*$|^(?:सब|सारे|सभी)\s+(?:को\s+)?(?:अप्रूव|रिजेक्ट|मंज़ूर|मंजूर)\s+(?:करो|कर\s*दो)[.!।]*$/iu;
const DECIDED =
  /\b(?:what did i (?:approve|deny|say (?:yes|no) to)|(?:my )?(?:approval|decision)s? history|maine kya (?:approve|manzoor|mana) kiya)\b|मैंने क्या (?:मंज़ूर|मंजूर|अप्रूव) किया/iu;

/** "Mark the task X done", "X wala task ho gaya", "टास्क X पूरा हो गया". */
const FINISH = [
  /^(?:please\s+)?(?:mark|tick)\s+(?:off\s+)?(?:the\s+|my\s+)?task\s+(.+?)\s+(?:as\s+)?(?:done|complete|completed|finished)[.!]?$/i,
  /^(?:please\s+)?(?:finish|complete|tick off)\s+(?:the\s+|my\s+)task\s+(.+?)[.!]?$/i,
  /^(.+?)\s+(?:wala\s+|wali\s+)?(?:task|kaam)\s+(?:ho\s*gaya|kar\s*diya|pura\s+(?:ho\s*gaya|kar\s*diya|kar(?:o|\s*do))|complete\s+(?:ho\s*gaya|kar\s*diya|kar(?:o|\s*do)))[.!]?$/i,
  /^टास्क\s+(.+?)\s+(?:पूरा\s+)?(?:हो\s+गया|कर\s+(?:दिया|दो))[।.!]?$/u,
];
/** "Use the tender checklist for my tasks", "add the ready list home bills", "GST wali taiyar list lagao". */
const START = [
  /^(?:please\s+)?(?:use|start|add(?:\s+task)?)\s+(?:the\s+)?ready\s+list\s+(?:of\s+|for\s+)?(.+?)(?:\s+(?:to|in|on)\s+my\s+(?:tasks?|list|to-?do).*)?[.!]?$/i,
  /^(?:please\s+)?(?:use|start|add(?:\s+task)?)\s+(?:the\s+)?(.+?)\s+(?:task\s+(?:list\s+)?template|ready\s+list|checklist)(?:\s+(?:to|for|in|on)\s+my\s+(?:tasks?|list|to-?do).*)?[.!]?$/i,
  /^(.+?)\s+(?:wali|ki)\s+taiyar\s+(?:task\s+)?list\s+.*(?:daa?lo|daal\s+do|laga(?:o|\s+do)|shuru\s+kar(?:o|\s*do)|add\s+kar(?:o|\s*do))[.!]?$/i,
  /^(.+?)\s+(?:की|वाली)\s+तैयार\s+(?:टास्क\s+)?लिस्ट\s+.*(?:डालो|डाल\s+दो|लगाओ|लगा\s+दो|शुरू\s+करो)[।.!]?$/u,
];
const captured = (patterns: readonly RegExp[], text: string) =>
  patterns.map((pattern) => pattern.exec(text)?.[1]?.trim()).find(Boolean) ?? "";

/** Ticks the one open to-do he names; anything less clear goes on to the task planner, which asks. */
function finish(text: string): string | null {
  const wanted = captured(FINISH, text).toLowerCase();
  if (!wanted || ASKING.test(text)) return null;
  const open = personalDesk.list();
  const same = open.filter((task) => task.title.toLowerCase() === wanted);
  const near = same.length
    ? same
    : open.filter((task) => task.title.toLowerCase().includes(wanted));
  if (near.length !== 1) return null;
  const done = personalDesk.settle(near[0]!.id, true);
  const next = done?.nextId ? personalDesk.list().find((task) => task.id === done.nextId) : null;
  return `Done: ${near[0]!.title}.${next?.dueAt ? ` It comes back at ${stamp(next.dueAt)}.` : ""}`;
}

function start(text: string): string | null {
  const wanted = captured(START, text);
  const entry = wanted && !ASKING.test(text) ? readyListOf(wanted) : null;
  if (!entry) return null;
  const added = startReadyList(entry);
  return added.length
    ? [
        `Added ${added.length} to-dos of “${entry.name}” to the list ${entry.list}:`,
        ...added.map((task) => `• ${task.title}${task.dueAt ? ` (${stamp(task.dueAt)})` : ""}`),
        entry.about,
      ].join("\n")
    : `Everything of “${entry.name}” is on your list already.`;
}

const stamp = (at: number) => new Date(at).toISOString();

function remind(text: string): string | null {
  if (ASKING.test(text)) return null;
  const said =
    REMIND_EN.exec(text)?.[1] ?? REMIND_KI.exec(text)?.[1] ?? REMIND_HI.exec(text)?.[1] ?? "";
  if (!said) return null;
  const { title, dueAt, ...extra } = readTaskLine(said, Date.now());
  if (!title) return null;
  const task = personalDesk.add(title, dueAt, extra);
  // "Usko 20 minute kar do" on the next line is about this one.
  talkAbout([{ one: "task", name: task.title, say: task.title }]);
  return [
    `Tracked: ${task.title}.`,
    task.dueAt ? ` I'll remind you at ${stamp(task.dueAt)}.` : "",
    task.repeat ? ` It comes back ${repeatWords(task.repeat)}.` : "",
    task.list ? ` List: ${task.list}.` : "",
  ].join("");
}

function waiting(): string {
  const rows = readWaiting();
  if (!rows.length) return "Nothing waits for your yes.";
  return [
    `${rows.length} ${rows.length === 1 ? "question waits" : "questions wait"} for your yes:`,
    ...rows.slice(0, 10).map((row) => `• ${row.who}: ${row.title}`),
    ...(rows.length > 10 ? [`and ${rows.length - 10} more`] : []),
    "Answer them on the Tasks page, under Waiting for your yes.",
  ].join("\n");
}

function decided(): string {
  const rows = decisions(governance.getSnapshot().items, ledger.getSnapshot().tasks, 10).filter(
    (row) => row.outcome !== "by itself",
  );
  if (!rows.length) return "You have not decided anything yet.";
  const word = {
    yes: "yes",
    no: "no",
    failed: "yes, but it failed",
    undone: "yes, then taken back",
    "by itself": "",
  };
  return [
    "Your last answers:",
    ...rows.map((row) => `• ${row.title}: ${word[row.outcome]} (${stamp(row.at)})`),
  ].join("\n");
}

/** The answer to a line about the to-do list or the approvals, or null when it is about something else. */
export function tasksChat(prompt: string): string | null {
  const text = String(prompt || "").trim();
  if (!text || text.length > 400) return null;
  if (DECIDED.test(text)) return decided();
  if (WAITING.test(text) || WAITING_HI.test(text)) return waiting();
  if (DECIDE_ALL.test(text))
    return readWaiting().length
      ? `${waiting()}\nI do not take one answer for all of them from a sentence.`
      : waiting();
  return start(text) ?? finish(text) ?? remind(text);
}
