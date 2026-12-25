// FRIDAY · tools/data/charts · lib/dot
//
// Graphviz DOT helpers: quoting that keeps a label a label (no attribute or HTML-label injection), a flowchart
// builder, a mind-map builder (laid out radially with twopi), and the fixed argument list for the dot binary.

const FORMATS = ["svg", "png", "pdf"];
const MAX_SOURCE = 200 * 1024;

/** A DOT double-quoted string: backslashes and quotes escaped, new lines as \n, control characters dropped. */
const quote = (value) =>
  `"${String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, "\\n")
    .replace(/[\u0000-\u001f\u007f]/g, "")}"`;

function flowchartDot(steps, direction = "TB") {
  if (!Array.isArray(steps) || !steps.length) throw new Error("steps needs at least one step.");
  if (steps.length > 500) throw new Error("At most 500 steps.");
  const ids = new Set();
  for (const step of steps) {
    const id = String((step && step.id) ?? "").trim();
    if (!id) throw new Error("Every step needs an id.");
    if (ids.has(id)) throw new Error(`The step id "${id}" is used twice.`);
    ids.add(id);
  }
  const lines = [
    "digraph flow {",
    `  rankdir=${direction === "LR" ? "LR" : "TB"};`,
    '  node [shape=box, style="rounded,filled", fillcolor="#eef2ff", color="#4f46e5", fontname="Segoe UI"];',
    '  edge [color="#6b7280"];',
  ];
  for (const step of steps) {
    const label = String(step.label ?? step.id);
    const decision = /\?\s*$/.test(label);
    lines.push(
      `  ${quote(step.id)} [label=${quote(label)}${decision ? ', shape=diamond, style="filled", fillcolor="#fef3c7", color="#d97706"' : ""}];`,
    );
  }
  for (const step of steps)
    for (const next of Array.isArray(step.next) ? step.next : []) {
      if (!ids.has(String(next)))
        throw new Error(`Step "${step.id}" points to an unknown step "${next}".`);
      lines.push(`  ${quote(step.id)} -> ${quote(next)};`);
    }
  lines.push("}");
  return lines.join("\n");
}

/** children: { "Topic": { "Sub": {} , "Leaf": null }, "Other": ["a", "b"] } (objects, arrays or leaves). */
function mindmapDot(topic, children) {
  if (!String(topic ?? "").trim()) throw new Error("topic is required.");
  const lines = [
    "graph mindmap {",
    "  layout=twopi; overlap=false; ranksep=1.4;",
    '  node [shape=box, style="rounded,filled", fillcolor="#f0fdf4", color="#059669", fontname="Segoe UI"];',
    '  edge [color="#9ca3af"];',
    `  n0 [label=${quote(topic)}, fillcolor="#d1fae5", fontsize=18, root=true];`,
  ];
  let count = 0;
  const walk = (parent, node, depth) => {
    if (depth > 8) throw new Error("The mind map is nested too deeply (8 levels at most).");
    const entries = Array.isArray(node)
      ? node.map((item) =>
          item && typeof item === "object"
            ? [Object.keys(item)[0], Object.values(item)[0]]
            : [item, null],
        )
      : node && typeof node === "object"
        ? Object.entries(node)
        : [];
    for (const [label, sub] of entries) {
      count += 1;
      if (count > 1000) throw new Error("At most 1000 nodes.");
      const id = `n${count}`;
      lines.push(`  ${id} [label=${quote(label)}];`, `  ${parent} -- ${id};`);
      walk(id, sub, depth + 1);
    }
  };
  walk("n0", children, 1);
  lines.push("}");
  return lines.join("\n");
}

/** The dot command line: the source always arrives on stdin, never as a file name or argument. */
function dotArgs(format, out, layout) {
  if (!FORMATS.includes(format)) throw new Error(`format must be one of ${FORMATS.join(", ")}.`);
  const args = [`-T${format}`];
  if (layout) args.push(`-K${layout}`);
  args.push("-o", out);
  return args;
}

module.exports = { quote, flowchartDot, mindmapDot, dotArgs, FORMATS, MAX_SOURCE };
