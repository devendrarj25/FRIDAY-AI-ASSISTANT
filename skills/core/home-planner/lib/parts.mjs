// FRIDAY · one skill made of several small calculators ("parts"). The same file stands in each such skill;
// core/__tests__/skills-builtin.test.ts keeps the copies equal.
import { plain } from "./words.mjs";

/** What a part answers when something is missing: the names of the inputs and one question. */
export const need = (names, question) => ({
  ok: false,
  needsInput: [names].flat(),
  error: question,
});

/**
 * run(input) over parts `{ id, gate, fields?, run(input, text) }`. A part is taken by `part`, by the words of the request,
 * or by its own typed fields. Several that fit answer together, the one said first leading.
 */
export function skillOf(parts, say) {
  return async function run(input = {}) {
    const raw = String(input.prompt ?? input.text ?? "");
    const text = plain(raw);
    let chosen;
    if (input.part) {
      chosen = parts.filter((part) => part.id === input.part || part.was?.includes(input.part));
      if (!chosen.length)
        return {
          ok: false,
          error: `There is no part "${input.part}". Parts: ${parts.map((part) => part.id).join(", ")}.`,
        };
    } else {
      const at = (part) => text.search(part.gate);
      chosen = parts.filter((part) => at(part) >= 0).sort((a, b) => at(a) - at(b));
      if (!chosen.length)
        chosen = parts
          .filter(
            (part) => part.fields?.length && part.fields.every((name) => input[name] !== undefined),
          )
          .slice(0, 1);
      if (!chosen.length) return { ok: false, error: say };
    }
    const answers = [];
    for (const part of chosen.slice(0, 4)) {
      try {
        answers.push({ part: part.id, ...(await part.run(input, text, raw)) });
      } catch (error) {
        answers.push({ part: part.id, ok: false, error: String(error?.message ?? error) });
      }
    }
    const good = answers.filter((one) => one.ok);
    if (!good.length) return answers[0];
    const [first, ...rest] = good;
    return {
      answer: first.answer,
      ...first,
      ...(rest.length ? { also: rest.map((one) => ({ part: one.part, answer: one.answer })) } : {}),
    };
  };
}

/** The numbers of a list: the typed field, or every number that stands in the words after the first colon or by itself. */
export function numbersOf(value, text = "") {
  if (Array.isArray(value)) return value.map(Number).filter(Number.isFinite);
  const source = value !== undefined && value !== null && value !== "" ? String(value) : text;
  const tail = source.includes(":") ? source.slice(source.lastIndexOf(":") + 1) : source;
  return (
    tail
      .replace(/(\d),(?=\d{3}(?!\d))/g, "$1")
      .match(/(?<![\w.])-?\d+(?:\.\d+)?(?![\w.]*[a-z%])/gi) || []
  ).map(Number);
}
