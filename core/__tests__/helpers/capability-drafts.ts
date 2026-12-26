/**
 * What a scripted coder model writes for one new item of each kind, in the form the forge asks for: small, real and
 * runnable, so the check in the throwaway folder is the real one.
 */
const block = (lang: string, text: string) => `\`\`\`${lang}\n${text}\n\`\`\``;
export const SKILL = (factor: number) =>
  [
    block(
      "json",
      JSON.stringify({
        name: "Acre to gunta",
        summary: "Turn acres into gunta",
        description: "Converts land area from acre to gunta.",
        phrases: ["{acre} acre in gunta", "{acre} acre kitna gunta hai"],
        permissions: [],
        params: {
          type: "object",
          additionalProperties: false,
          required: ["acre"],
          properties: { acre: { type: "number" } },
        },
        examples: [{ input: { acre: 2 } }],
      }),
    ),
    block(
      "js",
      `export async function run(input) {\n  const acre = Number(input.acre);\n  if (!Number.isFinite(acre)) return { ok: false, error: "Say how many acres." };\n  return { ok: true, answer: acre + " acre is " + acre * ${factor} + " gunta." };\n}`,
    ),
  ].join("\n");
export const PLUGIN = [
  block(
    "json",
    '{"name":"Turn note","summary":"Notes each finished turn","description":"Writes a note for each turn.","api":2,"permissions":[],"hooks":["on-turn-complete"],"samples":{"on-turn-complete":{"ok":true}}}',
  ),
  block(
    "js",
    'module.exports = { register() {}, "on-turn-complete": async (payload, ctx) => { ctx.fs.writeFile("last.json", JSON.stringify({ count: payload.count || 1 })); return { ok: true }; }, selfTest() { return { ok: true }; } };',
  ),
].join("\n");
export const AGENT = block(
  "json",
  '{"schema":2,"name":"Notes finder","summary":"Finds the notes of a folder","description":"Lists the files of a folder.","role":"Lists files","goal":"The files of the folder are listed","tools":["tools/filesystem/files#list"],"skills":[],"plan":[{"id":"look","use":"tools/filesystem/files#list","args":{"path":"."}}],"phrases":["find my notes files"],"permissions":[]}',
);
export const WORKFLOW = block(
  "json",
  '{"schema":2,"name":"Folder look","summary":"Lists a folder","description":"Lists the data folder.","schedule":"on demand","inputs":[],"steps":[{"id":"s1","label":"List the data folder","kind":"tool","ref":"tools/filesystem/files","action":"list","args":{"path":"data"},"risk":"safe"}]}',
);
export const MODULE = [
  block(
    "json",
    '{"schema":2,"name":"letter-count","title":"Letter count","summary":"Counts the letters of a text","description":"Counts letters.","permissions":[],"phrases":["count the letters of {text}"],"actions":{"count":{"title":"Count","summary":"Count the letters","risk":"safe","params":{"type":"object","additionalProperties":false,"required":["text"],"properties":{"text":{"type":"string"}}},"example":{"text":"friday"}}}}',
  ),
  block(
    "js",
    "module.exports = { count: async (tools, args) => ({ ok: true, letters: (String(args.text).match(/[a-z]/gi) || []).length }), self_test: async () => ({ ok: true }) };",
  ),
].join("\n");
