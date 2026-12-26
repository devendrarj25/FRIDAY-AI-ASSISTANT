// Checks an API contract before any code is written, and writes it out as OpenAPI 3.1.
// {"title":"Orders","endpoints":[{"method":"POST","path":"/orders","summary":"Create an order","auth":true,
//   "body":{"item":"string!","qty":"integer!","note":"string"},"responses":{"201":{"id":"string!"},"400":"error"}}]}
// A type ends in ! when the field is required and in [] when it is a list. "error" is the one shared error shape.
import { given as read, say, stop } from "./words.mjs";
const given = read();
if (given.prompt && !given.endpoints)
  // "POST /orders - create an order", one a line or separated by commas
  given.endpoints = [
    ...String(given.prompt).matchAll(
      /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[^\s,;]*)[ \t]*(?:[-–:][ \t]*([^\n,;]+))?/g,
    ),
  ].map((match) => ({
    method: match[1],
    path: match[2],
    ...(match[3] ? { summary: match[3].trim() } : {}),
  }));
const TYPES = [
  "string",
  "integer",
  "number",
  "boolean",
  "object",
  "date",
  "datetime",
  "email",
  "uuid",
];
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const endpoints = Array.isArray(given.endpoints) ? given.endpoints : [];
if (!endpoints.length)
  stop(
    "There is no contract to check yet: write the endpoints first, with method, path, what goes in and what comes out.",
  );
const problems = [];
const seen = new Map();
const paths = {};
const fieldOf = (raw, where) => {
  const text = String(raw);
  const match = /^(\w+)(\[\])?(!)?$/.exec(text);
  if (!match || !TYPES.includes(match[1])) {
    problems.push(`${where} has the unknown type “${text}” (use ${TYPES.join(", ")}).`);
    return { schema: {}, required: false };
  }
  const form = { date: "date", datetime: "date-time", email: "email", uuid: "uuid" }[match[1]];
  const one = form ? { type: "string", format: form } : { type: match[1] };
  return { schema: match[2] ? { type: "array", items: one } : one, required: Boolean(match[3]) };
};
const shapeOf = (fields, where) => {
  const properties = {};
  const required = [];
  for (const [name, raw] of Object.entries(fields || {})) {
    const field = fieldOf(raw, `${where} ${name}`);
    properties[name] = field.schema;
    if (field.required) required.push(name);
  }
  return { type: "object", properties, ...(required.length ? { required } : {}) };
};
const styles = { snake: new Set(), camel: new Set() };
const json = (schema) => ({ content: { "application/json": { schema } } });

for (const one of endpoints) {
  const method = String(one.method || "").toUpperCase();
  const path = String(one.path || "");
  const at = `${method || "?"} ${path || "?"}`;
  if (!METHODS.includes(method))
    problems.push(`${at}: the method is one of ${METHODS.join(", ")}.`);
  if (!/^\/[\w\-./{}]*$/.test(path))
    problems.push(`${at}: a path starts with / and has no spaces.`);
  const same = `${method} ${path.replace(/\{\w+\}/g, "{}").replace(/\/$/, "")}`;
  if (seen.has(same)) problems.push(`${at} is there twice.`);
  seen.set(same, true);
  if (/\/(?:get|create|update|delete|add|remove|fetch|list)(?:[-_A-Z/]|$)/.test(path))
    problems.push(`${at}: the method says what is done, so name the thing and not the action.`);
  if (/[A-Z]/.test(path.replace(/\{\w+\}/g, "")))
    problems.push(`${at}: write paths in small letters.`);
  if (!one.summary) problems.push(`${at} does not say what it is for.`);
  if (["GET", "DELETE"].includes(method) && one.body)
    problems.push(`${at}: a ${method} request has no body; use the query or the path.`);
  if (["POST", "PUT", "PATCH"].includes(method) && !one.body && one.body !== null)
    problems.push(`${at}: what goes in? Give the body, or null when nothing does.`);
  if (one.auth === undefined) problems.push(`${at}: say auth true or false.`);
  for (const name of [...Object.keys(one.body || {}), ...Object.keys(one.query || {})]) {
    if (name.includes("_")) styles.snake.add(name);
    else if (/[a-z][A-Z]/.test(name)) styles.camel.add(name);
  }
  const responses = Object.entries(one.responses || {});
  const codes = responses.map(([code]) => Number(code));
  if (codes.some((code) => !(code >= 100 && code < 600)))
    problems.push(`${at}: a response is named by its status, like 200.`);
  if (!codes.some((code) => code >= 200 && code < 300))
    problems.push(`${at}: no answer for when it works.`);
  const expected = [
    [one.body || one.query, 400, "a wrong request"],
    [one.auth, 401, "no sign-in"],
    [/\{\w+\}/.test(path), 404, "nothing found"],
  ];
  for (const [when, code, why] of expected)
    if (when && !codes.includes(code) && !(code === 400 && codes.includes(422)))
      problems.push(`${at}: ${code} (${why}) is missing.`);
  if (method === "GET" && /s$/.test(path) && !("limit" in (one.query || {})))
    problems.push(
      `${at}: a list without a limit grows without end; add limit and a cursor or a page.`,
    );
  const inPath = [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  const query = Object.entries(one.query || {}).map(([name, raw]) => {
    const field = fieldOf(raw, `${at} ${name}`);
    return { name, in: "query", required: field.required, schema: field.schema };
  });
  (paths[path] ||= {})[method.toLowerCase()] = {
    summary: String(one.summary || ""),
    ...(one.auth ? { security: [{ bearer: [] }] } : {}),
    ...(inPath.length || query.length
      ? {
          parameters: [
            ...inPath.map((name) => ({
              name,
              in: "path",
              required: true,
              schema: { type: "string" },
            })),
            ...query,
          ],
        }
      : {}),
    ...(one.body
      ? { requestBody: { required: true, ...json(shapeOf(one.body, `${at} body`)) } }
      : {}),
    responses: Object.fromEntries(
      responses.map(([code, shape]) => [
        code,
        shape === "error"
          ? { description: "Error", ...json({ $ref: "#/components/schemas/Error" }) }
          : {
              description: Number(code) < 300 ? "OK" : "Answer",
              ...(shape && typeof shape === "object" ? json(shapeOf(shape, `${at} ${code}`)) : {}),
            },
      ]),
    ),
  };
}
if (styles.snake.size && styles.camel.size)
  problems.push(
    `Field names mix two styles: ${[...styles.snake][0]} and ${[...styles.camel][0]}. Choose one.`,
  );
const openapi = {
  openapi: "3.1.0",
  info: { title: String(given.title || "API"), version: String(given.version || "1.0.0") },
  paths,
  components: {
    schemas: { Error: shapeOf({ code: "string!", message: "string!" }, "Error") },
    ...(endpoints.some((one) => one.auth)
      ? { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } }
      : {}),
  },
};
say({
  ok: problems.length === 0,
  problems,
  openapi,
  answer: problems.length
    ? `${endpoints.length} endpoint${endpoints.length > 1 ? "s" : ""}, ${problems.length} thing${problems.length > 1 ? "s" : ""} to settle: ${problems.join(" ")}`
    : `${endpoints.length} endpoint${endpoints.length > 1 ? "s" : ""}, nothing to settle.`,
});
