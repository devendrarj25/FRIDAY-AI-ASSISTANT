/**
 * FRIDAY · what a plugin may ask for: the one permission table.
 *
 * The sandbox, the risk shown on the page, the import, the owner's question and the page's words all read this table, so
 * a word can never mean one thing on the page and another to the runtime. An older name stays as an alias of the word it
 * always meant. A word that is not in the table asks for something FRIDAY does not know, so it counts as exec.
 *
 * `risk` is what the permission lets the plugin change; `private` marks the ones that show it the owner's own things.
 * Anything above "safe", and anything private, waits for the owner's yes when he switches the plugin on.
 */
"use strict";

const row = (label, meaning, risk = "safe", extra = {}) =>
  Object.freeze({ label, meaning, risk, private: false, aliases: [], ...extra });

const PERMISSIONS = Object.freeze({
  "fs.read": row("Read files", "may read files inside your FRIDAY folder", "safe", {
    aliases: ["workspace.read", "files.read"],
  }),
  "fs.write": row("Write files", "may write files inside your FRIDAY folder", "write", {
    aliases: ["workspace.write", "files.write"],
  }),
  network: row("Internet", "may reach the internet", "write", {
    aliases: ["web.access", "web", "internet", "http", "net"],
  }),
  notify: row("Notices", "may show you a few short notices", "safe", {
    aliases: ["notifications", "notification"],
  }),
  desk: row("Tasks", "may read your open tasks and add new ones", "write", {
    private: true,
    aliases: ["tasks", "desk.items"],
  }),
  memory: row("Own memory", "may remember its own notes on this PC", "safe"),
  "memory.owner": row("Your memory", "may search and add to what FRIDAY remembers", "write", {
    private: true,
  }),
  tools: row(
    "FRIDAY's tools",
    "may ask FRIDAY to run a tool, under the same permission rules",
    "safe",
    {
      aliases: ["tools.use", "tools.read", "tools.write"],
    },
  ),
  "tools.guard": row("Tool guard", "may stop a tool before it runs, never start one", "safe", {
    aliases: ["tools.observe"],
  }),
  "senses.window": row("Window titles", "sees the title of the window in front", "safe", {
    private: true,
    aliases: ["senses.foreground"],
  }),
  "senses.clipboard": row("Clipboard", "sees copied text, with secrets taken out", "safe", {
    private: true,
    aliases: ["clipboard"],
  }),
  "senses.downloads": row("Downloads", "sees the names of new files in Downloads", "safe", {
    private: true,
  }),
  "senses.calendar": row("Calendar", "sees the titles of your next events", "safe", {
    private: true,
  }),
  shell: row("Programs", "may start programs on this PC", "exec", {
    aliases: ["exec", "process", "child_process", "shell.exec", "process.exec"],
  }),
  host: row("Full access", "may do anything FRIDAY can do on this PC", "exec", {
    aliases: ["electron", "main-process", "node", "host.require"],
  }),
});

const BY_ALIAS = new Map();
for (const [name, entry] of Object.entries(PERMISSIONS)) {
  BY_ALIAS.set(name, name);
  for (const alias of entry.aliases) BY_ALIAS.set(alias, name);
}

const RANK = { safe: 0, write: 1, exec: 2 };
const rankOf = (risk) => RANK[risk] ?? RANK.exec;
const higher = (a, b) => (rankOf(a) >= rankOf(b) ? a : b);

/** The table's own name of a permission word, or the word itself when the table has none. */
function canonical(name) {
  const word = String(name || "")
    .trim()
    .toLowerCase();
  return BY_ALIAS.get(word) || word;
}

const canonicalList = (list) => [
  ...new Set((Array.isArray(list) ? list : []).map(canonical).filter(Boolean)),
];

const known = (name) => Object.prototype.hasOwnProperty.call(PERMISSIONS, canonical(name));

/** The tier the permissions of a plugin call for. An unknown word is exec: nobody can say what it means. */
function riskOf(list) {
  let risk = "safe";
  for (const name of canonicalList(list)) risk = higher(risk, PERMISSIONS[name]?.risk || "exec");
  return risk;
}

/** What the page and the owner's question show for each permission. */
function describe(list) {
  return canonicalList(list).map((name) => {
    const entry = PERMISSIONS[name];
    return entry
      ? {
          name,
          label: entry.label,
          meaning: entry.meaning,
          risk: entry.risk,
          private: entry.private,
        }
      : {
          name,
          label: name,
          meaning: "is not a permission FRIDAY knows",
          risk: "exec",
          private: false,
        };
  });
}

const has = (list, name) => canonicalList(list).includes(canonical(name));

/** Does this list hold something that waits for the owner's yes? */
const wantsYes = (list) => describe(list).some((entry) => entry.risk !== "safe" || entry.private);

module.exports = {
  PERMISSIONS,
  canonical,
  canonicalList,
  known,
  riskOf,
  higher,
  describe,
  has,
  wantsYes,
};
