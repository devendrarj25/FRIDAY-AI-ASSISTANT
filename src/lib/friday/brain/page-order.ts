/**
 * FRIDAY · "open settings", "tasks page kholo", "कनेक्टर्स खोलो"
 *
 * A page of FRIDAY's own window, or a tab of one, by the name the owner reads on it. Without this an order to open one of
 * her pages went on as a program to start on Windows. Only a whole name counts, so "open chrome" is never taken here, and
 * "browser" and "terminal" alone stay the programs they usually mean. Loaded when a line begins like such an order.
 */
import { ALL_NAV_ITEMS, SETTINGS_NAV } from "../navigation";
import { PAGE_ADDRESSES } from "../page-addresses";
import { SETTINGS_ADDRESS, SETTINGS_SECTIONS } from "../settings-sections";

export type OwnPage = { route: string; label: string };

/** Names in Hindi letters, and everyday ones, beside the label and the address of a page. */
const ALSO: Record<string, readonly string[]> = {
  "/": ["main window", "home", "chat", "मुख्य पेज", "चैट"],
  "/brain": ["ब्रेन"],
  "/memory": ["memories", "मेमोरी", "याददाश्त"],
  "/library": ["लाइब्रेरी"],
  "/models": ["मॉडल", "मॉडल्स"],
  "/self-management": ["approvals", "सेल्फ मैनेजमेंट"],
  "/status": ["status", "स्टेटस"],
  "/system": ["हार्डवेयर"],
  "/agents": ["एजेंट", "एजेंट्स"],
  "/skills": ["स्किल", "स्किल्स"],
  "/tools": ["टूल", "टूल्स"],
  "/plugins": ["प्लगइन", "प्लगइन्स"],
  "/modules": ["मॉड्यूल", "मॉड्यूल्स"],
  "/workflows": ["वर्कफ़्लो", "वर्कफ्लो", "वर्कफ़्लोज़"],
  "/automations": ["ऑटोमेशन", "ऑटोमेशन्स"],
  "/connectors": ["connector", "mcp", "कनेक्टर", "कनेक्टर्स"],
  "/devices": ["phone page", "डिवाइस", "डिवाइसेज़"],
  "/n8n": ["n8n"],
  "/hub": ["hub"],
  "/doctor": ["setup", "डॉक्टर"],
  "/install-manager": ["installer", "इंस्टॉल मैनेजर"],
  "/tasks": ["to do", "todo", "to do list", "todo list", "task list", "टास्क", "टास्क्स"],
  "/projects": ["workspaces", "प्रोजेक्ट", "प्रोजेक्ट्स"],
  "/workspace": ["फोल्डर्स"],
  "/sandbox": ["सैंडबॉक्स"],
  "/logs": ["log", "लॉग", "लॉग्स"],
  "/settings": ["setting", "friday settings", "सेटिंग", "सेटिंग्स"],
};
/** Alone these name a program of the PC; with the word page they are hers. */
const PROGRAMS = new Set(["browser", "terminal", "hardware", "system", "home", "chat", "setup"]);

const plain = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();

type Named = OwnPage & { program: boolean };

/** Every page, then every tab whose name stands on one page only. Built once. */
let table: Map<string, Named> | null = null;
function names(): Map<string, Named> {
  if (table) return table;
  const out = new Map<string, Named>();
  for (const { to, label } of [...ALL_NAV_ITEMS, SETTINGS_NAV])
    for (const name of [
      label,
      label.replace(/\s*&.*$/, ""),
      label.replace(/^friday\s+/i, ""),
      to.slice(1),
      ...(ALSO[to] ?? []),
    ]) {
      const key = plain(name);
      if (key && !out.has(key))
        out.set(key, {
          route: to,
          label: label.replace(/\s*\(.*$/, ""),
          program: PROGRAMS.has(key),
        });
    }
  const tabs = PAGE_ADDRESSES.flatMap(({ path, sections }) =>
    sections.map((section) => ({ path, ...section, name: plain(section.label) })),
  );
  for (const tab of tabs) {
    if (out.has(tab.name) || tabs.filter((other) => other.name === tab.name).length > 1) continue;
    out.set(tab.name, {
      route: `${tab.path}?section=${tab.key}`,
      label: tab.label,
      // One everyday word ("work", "services") names a tab only with the word tab or page beside it.
      program: !tab.name.includes(" "),
    });
  }
  // "Voice settings kholo", "autonomy settings".
  for (const { key, label } of SETTINGS_SECTIONS)
    for (const name of [`${label} settings`, `settings ${label}`, `${label} setting`])
      if (!out.has(plain(name)))
        out.set(plain(name), {
          route: SETTINGS_ADDRESS.route({ section: key }),
          label: `Settings, ${label}`,
          program: false,
        });
  // "Module page", "agent section": the name of a page in the singular, only with the word page beside it.
  for (const [name, page] of [...out])
    if (/^\p{L}{3,}s$/u.test(name) && !out.has(name.slice(0, -1)))
      out.set(name.slice(0, -1), { ...page, program: true });
  return (table = out);
}

const VERB_FIRST =
  /^(?:(?:please|friday|zara)[\s,]+)*(?:open|show(?:\s+me)?|go\s+to|take\s+me\s+to|switch\s+to|jump\s+to)\s+/iu;
const VERB_LAST =
  /\s+(?:(?:ko|को)\s+)?(?:kholo|khol\s*do|open\s+kar\s*(?:o|do)|dikhao|dikha\s*do|par\s+(?:jao|chalo|le\s*chalo)|खोलो|खोल\s*दो|दिखाओ|दिखा\s*दो|पर\s+(?:जाओ|चलो))\s*$/iu;
const NOUN =
  /\s+(?:(?:wal[aie]|ka|ke|ki|वाल[ाीे]|का|के|की)\s+)?(?:page|section|tab|screen|पेज|सेक्शन|टैब)$/iu;

/** The page of her own a line orders open, or null when it names none of them. */
export function pageOrder(line: string): OwnPage | null {
  const said = line.replace(/[\s.!?।]+$/u, "").trim();
  const first = VERB_FIRST.test(said);
  // "Module page", "collections wala tab": the name of a page and nothing else asks for it too.
  if (!first && !VERB_LAST.test(said) && !NOUN.test(said)) return null;
  // "Show my tasks" and "tasks dikhao" ask for the tasks themselves; the page is meant when it is named as one.
  const shows =
    /^(?:\S+\s+)*?show\b/iu.test(said) || /(?:dikhao|dikha\s*do|दिखाओ|दिखा\s*दो)\s*$/iu.test(said);
  const rest = said
    .replace(VERB_FIRST, "")
    .replace(VERB_LAST, "")
    .replace(
      /^(?:the|my|your|friday'?s|friday\s+(?:ka|ki|ke)|mera|meri|mere|apna|apni|मेरा|मेरी|मेरे)\s+/iu,
      "",
    );
  const noun = NOUN.test(rest);
  const found = names().get(plain(rest.replace(NOUN, "")));
  if (!found || ((found.program || shows) && !noun)) return null;
  return { route: found.route, label: found.label };
}
