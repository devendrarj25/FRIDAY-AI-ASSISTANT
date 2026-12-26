// Checks a worked answer: does a value satisfy the equation, is a derivative or an integral right, which roots lie in a
// range. One JSON object in the arguments (a long one may be split over several), one JSON answer.
// {"equation":"x^2-5x+6=0","values":{"x":2}}            is it true, and by how much not
// {"expression":"0.5*m*v^2","values":{"m":2,"v":3}}     its value
// {"derivative":{"of":"x^3","var":"x","at":2,"claim":12}}
// {"integral":{"of":"x^2","var":"x",from:0,to:3,"claim":9}}
// {"roots":{"equation":"x^2-5x+6=0","var":"x",from:-10,to:10}}
// "degrees":true reads the angles of sin, cos and tan in degrees.
import { given as read, say, stop } from "./words.mjs";
const given = read();
const prompt = String(given.prompt || "");
if (
  prompt &&
  !["equation", "expression", "derivative", "integral", "roots"].some((key) => given[key])
) {
  // "solve x^2 - 5x + 6 = 0", "is x = 2 a root of x^2 - 5x + 6 = 0"
  const sides = [...prompt.matchAll(/[-+*/^().\d\sa-z²³√π]*=[-+*/^().\d\sa-z²³√π]*/gi)].map(
    (match) =>
      match[0]
        .split(/\s+/)
        .filter(
          (part) =>
            !/^\p{L}{2,}$/u.test(part) || /^(?:sin|cos|tan|ln|log|exp|sqrt|pi)$/i.test(part),
        )
        .join(" ")
        .toLowerCase(),
  );
  const letters = (text) =>
    new Set((text.match(/[a-z]+/g) || []).filter((one) => one.length === 1 && one !== "e"));
  const equation = sides.find(
    (side) =>
      letters(side).size === 1 && /\d/.test(side) && !/^\s*[a-z]\s*=\s*-?[\d.]+\s*$/.test(side),
  );
  if (!equation)
    stop(
      "There is nothing to check yet: work it out first, then give the equation with its values.",
    );
  given.roots = { equation: equation.trim(), var: [...letters(equation)][0] };
}

const turn = given.degrees ? Math.PI / 180 : 1;
const FUNCTIONS = {
  sin: (x) => Math.sin(x * turn),
  cos: (x) => Math.cos(x * turn),
  tan: (x) => Math.tan(x * turn),
  asin: (x) => Math.asin(x) / turn,
  acos: (x) => Math.acos(x) / turn,
  atan: (x) => Math.atan(x) / turn,
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  ln: Math.log,
  log: Math.log10,
  exp: Math.exp,
  abs: Math.abs,
};
const CONSTANTS = { pi: Math.PI, e: Math.E };

/** An expression as a function of its values. "2x", "3(x+1)" and "xy" (when x and y are given) are products. */
function compile(source, names) {
  const text = String(source)
    .replace(/[−–]/g, "-")
    .replace(/[×·]/g, "*")
    .replace(/÷/g, "/")
    .replace(/²/g, "^2")
    .replace(/³/g, "^3")
    .replace(/\*\*/g, "^")
    .replace(/π/g, "pi")
    .replace(/√/g, "sqrt");
  const tokens = [];
  const reader = /\s*(?:(\d+(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+)|([a-z]\w*)|([-+*/^()]))/giy;
  let at = 0;
  while (at < text.trimEnd().length) {
    reader.lastIndex = at;
    const match = reader.exec(text);
    if (!match) stop(`I cannot read "${text.slice(at, at + 12).trim()}" in ${source}.`);
    at = reader.lastIndex;
    if (match[1]) tokens.push({ number: Number(match[1]) });
    else if (match[2]) tokens.push(...namesIn(match[2], names));
    else tokens.push({ sign: match[3] });
  }
  let i = 0;
  const is = (sign) => tokens[i]?.sign === sign;
  const sum = () => {
    let left = product();
    while (is("+") || is("-")) {
      const plus = tokens[i++].sign === "+";
      const [a, b] = [left, product()];
      left = plus ? (v) => a(v) + b(v) : (v) => a(v) - b(v);
    }
    return left;
  };
  const product = () => {
    let left = signed();
    for (;;) {
      if (is("*") || is("/")) {
        const times = tokens[i++].sign === "*";
        const [a, b] = [left, signed()];
        left = times ? (v) => a(v) * b(v) : (v) => a(v) / b(v);
      } else if (i < tokens.length && (!tokens[i].sign || is("("))) {
        const [a, b] = [left, power()];
        left = (v) => a(v) * b(v);
      } else return left;
    }
  };
  const signed = () => {
    if (is("-")) {
      i += 1;
      const inner = signed();
      return (v) => -inner(v);
    }
    if (is("+")) i += 1;
    return power();
  };
  const power = () => {
    const base = atom();
    if (!is("^")) return base;
    i += 1;
    const top = signed();
    return (v) => base(v) ** top(v);
  };
  const atom = () => {
    const token = tokens[i++];
    if (!token) stop(`${source} ends too early.`);
    if (token.number !== undefined) return () => token.number;
    if (token.call) {
      const inner = atom();
      return (v) => FUNCTIONS[token.call](inner(v));
    }
    if (token.name) return (v) => v[token.name];
    if (token.sign !== "(") stop(`${source} has a "${token.sign}" where a value should stand.`);
    const inner = sum();
    if (!is(")")) stop(`A bracket is not closed in ${source}.`);
    i += 1;
    return inner;
  };
  const whole = sum();
  if (i < tokens.length) stop(`A bracket is closed twice in ${source}.`);
  return whole;
}

function namesIn(word, names) {
  const known = (name) => names.includes(name) || name in CONSTANTS;
  if (word in FUNCTIONS) return [{ call: word }];
  if (known(word)) return [{ name: word }];
  if ([...word].every(known)) return [...word].map((name) => ({ name }));
  return stop(`What is ${word}? Give its value under "values".`);
}

const round = (value) => (Number.isFinite(value) ? Number(value.toPrecision(10)) : value);
const close = (a, b) =>
  Math.abs(a - b) <= Math.max(1e-6, 1e-6 * Math.max(Math.abs(a), Math.abs(b)));
const lower = (text) => text[0].toLowerCase() + text.slice(1);
const values = { ...CONSTANTS, ...(given.values || {}) };
for (const [name, value] of Object.entries(values)) {
  values[name] = Number(value);
  if (value === "" || value === null || !Number.isFinite(values[name]))
    stop(`${name} is not a number.`);
}
const ask = (object, names, what) => {
  const missing = names.filter((name) => object[name] === undefined || object[name] === "");
  if (missing.length) stop(`For ${what} I need ${missing.join(", ")}.`);
};
const out = {};

if (given.equation) {
  const sides = String(given.equation).split("=");
  if (sides.length !== 2) stop("An equation has one = sign.");
  const [left, right] = sides.map((side) => round(compile(side, Object.keys(values))(values)));
  const holds = close(left, right);
  out.equation = { left, right, holds };
  out.answer = holds
    ? `Right: both sides are ${left}.`
    : `Not right: the left side is ${left} and the right side is ${right}.`;
} else if (given.expression) {
  out.value = round(compile(given.expression, Object.keys(values))(values));
  if (!Number.isFinite(out.value)) stop(`${given.expression} has no value for these numbers.`);
  out.answer = `${given.expression} = ${out.value}`;
} else if (given.derivative) {
  const { of, at, claim } = given.derivative;
  const name = given.derivative.var || "x";
  ask(given.derivative, ["of", "at"], "a derivative");
  const f = compile(of, [...Object.keys(values), name]);
  const x = Number(at);
  const h = 1e-3 * Math.max(1, Math.abs(x));
  const y = (d) => f({ ...values, [name]: x + d });
  const slope = (8 * (y(h) - y(-h)) - (y(2 * h) - y(-2 * h))) / (12 * h);
  check(slope, claim, `The slope of ${of} at ${name} = ${at}`);
} else if (given.integral) {
  const { of, from, to, claim } = given.integral;
  const name = given.integral.var || "x";
  ask(given.integral, "of from to".split(" "), "an integral");
  const f = compile(of, [...Object.keys(values), name]);
  const [a, b] = [Number(from), Number(to)];
  const parts = 2000;
  const step = (b - a) / parts;
  let total = 0;
  for (let k = 0; k <= parts; k += 1)
    total += (k === 0 || k === parts ? 1 : k % 2 ? 4 : 2) * f({ ...values, [name]: a + k * step });
  check((total * step) / 3, claim, `The integral of ${of} from ${from} to ${to}`);
} else if (given.roots) {
  ask(given.roots, ["equation"], "the roots");
  const name = given.roots.var || "x";
  const [left, right = "0"] = String(given.roots.equation).split("=");
  const names = [...Object.keys(values), name];
  const [a, b] = [compile(left, names), compile(right, names)];
  const f = (x) => a({ ...values, [name]: x }) - b({ ...values, [name]: x });
  const [low, high] = [Number(given.roots.from ?? -100), Number(given.roots.to ?? 100)];
  if (!(high > low)) stop("The range for the roots is empty.");
  out.roots = rootsOf(f, low, high);
  out.answer = out.roots.length
    ? `${name} = ${out.roots.join(", ")} between ${low} and ${high}.`
    : `No root of ${given.roots.equation} between ${low} and ${high}.`;
} else stop("Give an equation with its values, an expression, a derivative, an integral or roots.");

/** Where f crosses or touches zero: a fine walk, then halving (a crossing) or a search for the lowest |f| (a touch). */
function rootsOf(f, low, high) {
  const parts = 4000;
  const step = (high - low) / parts;
  const found = [];
  const add = (x) => {
    const value = Math.abs(x) < 1e-9 ? 0 : Number(x.toFixed(8));
    if (Math.abs(f(x)) < 1e-6 && !found.some((other) => Math.abs(other - value) < 1e-5))
      found.push(value);
  };
  for (let k = 0; k <= parts; k += 1) {
    const x = low + k * step;
    if (f(x) === 0) add(x);
    let [a, b] = [x, x + step];
    if (k < parts && f(a) * f(b) < 0) {
      for (let n = 0; n < 80; n += 1) {
        const middle = (a + b) / 2;
        if (f(a) * f(middle) <= 0) b = middle;
        else a = middle;
      }
      add((a + b) / 2);
    } else if (k > 0 && k < parts) {
      const size = (z) => Math.abs(f(z));
      if (size(x) > size(x - step) || size(x) > size(x + step)) continue;
      [a, b] = [x - step, x + step];
      for (let n = 0; n < 100; n += 1) {
        const [p, q] = [a + (b - a) / 3, b - (b - a) / 3];
        if (size(p) < size(q)) b = q;
        else a = p;
      }
      add((a + b) / 2);
    }
  }
  return found.sort((x, y) => x - y);
}

function check(value, claim, what) {
  if (!Number.isFinite(value)) stop(`${what} has no value.`);
  out.value = Number(value.toPrecision(7));
  if (claim === undefined) {
    out.answer = `${what} is ${out.value}.`;
    return;
  }
  const said = Number(claim);
  out.holds = Math.abs(value - said) <= Math.max(1e-5, 1e-5 * Math.abs(value));
  out.answer = out.holds
    ? `Right: ${lower(what)} is ${out.value}.`
    : `Not right: ${lower(what)} is ${out.value}, not ${claim}.`;
}

say(out);
