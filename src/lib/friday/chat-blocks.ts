/**
 * FRIDAY · chat message blocks
 *
 * Splits a chat message into prose and fenced code blocks so the chat can show
 * code in its own box with a Copy button, and reads the prose of an answer
 * (headings, lists, tables, bold and links) as data. No markdown library.
 * CommonMark-style fences (``` or ~~~, three or more) open code. A
 * closing fence must use the same character and be at least as long as the
 * opening one, so a ```` fence can contain ``` lines. A fence that is never
 * closed (a reply still streaming) runs to the end of the text.
 */

export type ChatBlock =
  { kind: "text"; text: string } | { kind: "code"; lang: string; code: string; closed: boolean };

const OPEN = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;

export function splitChatBlocks(text: string): ChatBlock[] {
  if (!text) return [];
  const lines = text.split("\n");
  const blocks: ChatBlock[] = [];
  let prose: string[] = [];
  let i = 0;
  const flushProse = () => {
    const joined = prose.join("\n");
    if (joined.trim()) blocks.push({ kind: "text", text: joined });
    prose = [];
  };
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const open = OPEN.exec(line);
    if (!open) {
      prose.push(line);
      i += 1;
      continue;
    }
    const fence = open[1] ?? "```";
    const char = fence[0] ?? "`";
    const lang = (open[2] ?? "").toLowerCase();
    const body: string[] = [];
    let closed = false;
    i += 1;
    while (i < lines.length) {
      const inner = lines[i] ?? "";
      const trimmed = inner.trim();
      if (
        trimmed.length >= fence.length &&
        trimmed.split("").every((c) => c === char) &&
        /^ {0,3}\S/.test(inner)
      ) {
        closed = true;
        i += 1;
        break;
      }
      body.push(inner);
      i += 1;
    }
    flushProse();
    blocks.push({ kind: "code", lang, code: body.join("\n"), closed });
  }
  flushProse();
  return blocks;
}

/* ------------------------------------------------------------ the prose of an answer */

/** A piece of a line. Everything is data for React elements: no HTML is ever built, so nothing needs sanitising. */
export type Inline =
  | { t: "text"; text: string }
  | { t: "code"; text: string }
  | { t: "bold" | "italic" | "strike"; kids: Inline[] }
  | { t: "link"; href: string; kids: Inline[] };

export type ListItem = { depth: number; marker: string; text: string; done?: boolean };

export type AnswerBlock =
  | { k: "text"; text: string }
  | { k: "heading"; level: number; text: string }
  | { k: "list"; items: ListItem[] }
  | { k: "quote"; text: string }
  | { k: "table"; head: string[]; align: ("left" | "center" | "right")[]; rows: string[][] }
  | { k: "rule" }
  | { k: "code"; lang: string; code: string; closed: boolean };

const HEADING = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const ITEM = /^(\s*)([-*+•]|\d{1,9}[.)])\s+(.*)$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const DIVIDER = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function cells(line: string): string[] {
  const body = line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "");
  return body.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

/** Headings, lists, quotes, tables and paragraphs of one piece of prose (no fences in it). */
function proseBlocks(text: string): AnswerBlock[] {
  const lines = text.split("\n");
  const out: AnswerBlock[] = [];
  let plain: string[] = [];
  const flush = () => {
    const joined = plain.join("\n").replace(/^\n+|\s+$/g, "");
    if (joined.trim()) out.push({ k: "text", text: joined });
    plain = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const next = lines[i + 1] ?? "";
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      out.push({ k: "heading", level: heading[1]!.length, text: heading[2]! });
      continue;
    }
    if (RULE.test(line)) {
      flush();
      out.push({ k: "rule" });
      continue;
    }
    if (line.includes("|") && next.includes("|") && next.includes("-") && DIVIDER.test(next)) {
      const head = cells(line);
      const marks = cells(next);
      if (head.length > 1 && marks.length === head.length) {
        flush();
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && (lines[i] ?? "").trim() && (lines[i] ?? "").includes("|")) {
          const row = cells(lines[i] ?? "");
          rows.push(head.map((_, at) => row[at] ?? ""));
          i += 1;
        }
        i -= 1;
        const align = marks.map((m) =>
          m.startsWith(":") && m.endsWith(":") ? "center" : m.endsWith(":") ? "right" : "left",
        );
        out.push({ k: "table", head, align, rows });
        continue;
      }
    }
    if (QUOTE.test(line)) {
      flush();
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i] ?? "")) {
        body.push(QUOTE.exec(lines[i] ?? "")![1]!);
        i += 1;
      }
      i -= 1;
      out.push({ k: "quote", text: body.join("\n") });
      continue;
    }
    if (ITEM.test(line)) {
      flush();
      const items: ListItem[] = [];
      while (i < lines.length) {
        const row = lines[i] ?? "";
        const item = ITEM.exec(row);
        if (item) {
          const task = /^\[([ xX])\]\s+(.*)$/.exec(item[3]!);
          items.push({
            depth: Math.min(4, Math.floor(item[1]!.replace(/\t/g, "  ").length / 2)),
            marker: /\d/.test(item[2]!) ? item[2]! : "•",
            text: task ? task[2]! : item[3]!,
            ...(task ? { done: task[1] !== " " } : {}),
          });
        } else if (/^\s{2,}\S/.test(row) && items.length) {
          // A line that goes on under its item.
          items[items.length - 1]!.text += `\n${row.trim()}`;
        } else break;
        i += 1;
      }
      i -= 1;
      out.push({ k: "list", items });
      continue;
    }
    plain.push(line);
  }
  flush();
  return out;
}

/** The blocks of an answer: fenced code as above, and the prose between as headings, lists, quotes and tables. */
export function answerBlocks(text: string): AnswerBlock[] {
  return splitChatBlocks(text).flatMap((block): AnswerBlock[] =>
    block.kind === "code"
      ? [{ k: "code", lang: block.lang, code: block.code, closed: block.closed }]
      : proseBlocks(block.text),
  );
}

/** Only a web or mail address becomes a link: nothing a model writes can open a file, a script or a program. */
export function safeHref(raw: string): string | null {
  const href = raw.trim();
  return /^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i.test(href) ? href : null;
}

const INLINE =
  /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\[([^\]\n]{1,300})\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__(?!\w)|~~(?=\S)([\s\S]*?\S)~~|(?<![*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![*\w])|(?<![_\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?![_\w])|(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?])/g;

/** Bold, italic, struck, code and links of one line. A marker that is not closed yet stays as it was written. */
export function inlineOf(text: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let at = 0;
  const plain = (value: string) => {
    if (value) out.push({ t: "text", text: value });
  };
  // Nesting this deep, or one line this long, is not prose: it stays as it was written.
  if (depth > 4 || text.length > 20_000) return text ? [{ t: "text", text }] : [];
  for (const m of text.matchAll(INLINE)) {
    const [whole, , code, label, target, bold, bold2, strike, star, under, bare] = m;
    let piece: Inline;
    if (code !== undefined) piece = { t: "code", text: code };
    else if (label !== undefined) {
      const href = safeHref(target ?? "");
      if (!href) continue;
      piece = { t: "link", href, kids: inlineOf(label, depth + 1) };
    } else if (bare !== undefined)
      piece = { t: "link", href: bare, kids: [{ t: "text", text: bare }] };
    else if (bold !== undefined || bold2 !== undefined)
      piece = { t: "bold", kids: inlineOf(bold ?? bold2 ?? "", depth + 1) };
    else if (strike !== undefined) piece = { t: "strike", kids: inlineOf(strike, depth + 1) };
    else piece = { t: "italic", kids: inlineOf(star ?? under ?? "", depth + 1) };
    plain(text.slice(at, m.index));
    out.push(piece);
    at = m.index + whole.length;
  }
  plain(text.slice(at));
  return out;
}

/**
 * An answer cut after every blank line that stands outside a fence, and after every closed fence. A piece never changes
 * once the next one has begun, so while an answer grows only its last piece is read and drawn again.
 */
export function answerPieces(text: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  let pos = 0;
  let fence = "";
  const cut = (end: number) => {
    const piece = text.slice(start, end);
    if (piece.trim()) pieces.push(piece);
    start = end;
  };
  while (pos < text.length) {
    const nl = text.indexOf("\n", pos);
    // The last line may still grow.
    if (nl < 0) break;
    const line = text.slice(pos, nl);
    pos = nl + 1;
    if (fence) {
      const t = line.trim();
      if (/^ {0,3}\S/.test(line) && t.length >= fence.length && t === fence[0]!.repeat(t.length)) {
        fence = "";
        cut(pos);
      }
      continue;
    }
    const open = OPEN.exec(line);
    if (open) fence = open[1]!;
    else if (!line.trim()) cut(pos);
  }
  cut(text.length);
  return pieces;
}
