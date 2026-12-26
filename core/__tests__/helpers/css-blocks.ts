/** A small reader of a style sheet for the tests that ask what a rule does. */
export type Block = { stack: string[]; selector: string; decls: Array<[string, string]> };

/** A small CSS reader: comments out, nesting flattened, one entry per block that holds declarations. */
export function readCss(text: string): Block[] {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks: Block[] = [];
  const stack: string[] = [];
  let buf = "";
  const flush = () => {
    const decls: Array<[string, string]> = [];
    for (const part of buf.split(";")) {
      const i = part.indexOf(":");
      if (i > 0) decls.push([part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim()]);
    }
    buf = "";
    return decls;
  };
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i] as string;
    if (ch === "{") {
      stack.push(buf.trim().replace(/\s+/g, " "));
      buf = "";
    } else if (ch === "}") {
      const decls = flush();
      if (decls.length)
        blocks.push({ stack: [...stack], selector: stack[stack.length - 1] ?? "", decls });
      stack.pop();
    } else buf += ch;
  }
  return blocks;
}
