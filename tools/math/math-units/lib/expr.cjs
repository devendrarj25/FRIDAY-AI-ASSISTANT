// FRIDAY · tools/math/math-units · lib/expr
//
// An arithmetic evaluator of its own (shunting-yard to reverse Polish, then a stack machine). It knows numbers,
// + - * / ^ %, parentheses, a fixed list of functions and the constants pi and e, and nothing else: any other name is
// refused, and there is no eval and no Function anywhere. `%` after a number is "percent" (50% = 0.5); between two
// numbers it is the remainder. Read as people write it: 2000 + 18% adds 18 percent of 2000, 15% of 2000 takes a part,
// and 1,50,000, १२, 12 x 4 and 2 lakh are what they look like.
const FUNCTIONS = {
  sqrt: [1, Math.sqrt],
  cbrt: [1, Math.cbrt],
  sin: [1, Math.sin],
  cos: [1, Math.cos],
  tan: [1, Math.tan],
  asin: [1, Math.asin],
  acos: [1, Math.acos],
  atan: [1, Math.atan],
  log: [1, Math.log10],
  ln: [1, Math.log],
  log2: [1, Math.log2],
  exp: [1, Math.exp],
  abs: [1, Math.abs],
  round: [1, Math.round],
  floor: [1, Math.floor],
  ceil: [1, Math.ceil],
  min: [2, Math.min],
  max: [2, Math.max],
  pow: [2, Math.pow],
};
const CONSTANTS = { pi: Math.PI, e: Math.E };
const OPS = {
  "+": { prec: 1, right: false, fn: (a, b) => a + b },
  "-": { prec: 1, right: false, fn: (a, b) => a - b },
  "*": { prec: 2, right: false, fn: (a, b) => a * b },
  "/": { prec: 2, right: false, fn: (a, b) => a / b },
  mod: { prec: 2, right: false, fn: (a, b) => a % b },
  "^": { prec: 4, right: true, fn: (a, b) => a ** b },
  neg: { prec: 3, right: true, unary: true, fn: (a) => -a },
};
const MAX_LENGTH = 500;
/** Words that scale the number before them, in the spelling Unicode settles on. */
const SCALE = Object.fromEntries(
  [
    ["thousand", 1e3],
    ["hazar", 1e3],
    ["हजार", 1e3],
    ["हज़ार", 1e3],
    ["lakh", 1e5],
    ["lakhs", 1e5],
    ["lac", 1e5],
    ["लाख", 1e5],
    ["million", 1e6],
    ["crore", 1e7],
    ["crores", 1e7],
    ["करोड", 1e7],
    ["करोड़", 1e7],
    ["billion", 1e9],
  ].map(([word, factor]) => [word.normalize("NFC"), factor]),
);

function tokenize(source) {
  const text = String(source || "")
    .normalize("NFC")
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/−/g, "-")
    .replace(/[\u0966-\u096f]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
    .replace(/([\d)])\s*[xX]\s*(?=[\d(.])/g, "$1*")
    .replace(/[₹]/g, "")
    .replace(/\*\*/g, "^");
  if (!text.trim()) throw new Error("Give the expression.");
  if (text.length > MAX_LENGTH)
    throw new Error(`Keep the expression under ${MAX_LENGTH} characters.`);
  const tokens = [];
  // Inside a function's brackets a comma separates numbers; anywhere else it groups their digits.
  const brackets = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const grouped =
      !brackets.includes("fn") &&
      /^\d{1,3}(?:,\d{2,3})*,\d{3}(?:\.\d+)?(?![\d,])/.exec(text.slice(i));
    const num = grouped || /^(\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (num) {
      tokens.push({ type: "num", value: Number(num[0].replace(/,/g, "")) });
      i += num[0].length;
      continue;
    }
    const word = /^(?:[A-Za-z_][A-Za-z_0-9]*|[\u0900-\u0963]+)/.exec(text.slice(i));
    if (word) {
      const name = word[0].toLowerCase();
      if (Object.prototype.hasOwnProperty.call(FUNCTIONS, name)) tokens.push({ type: "fn", name });
      else if (Object.prototype.hasOwnProperty.call(CONSTANTS, name))
        tokens.push({ type: "num", value: CONSTANTS[name] });
      else if (name === "mod") tokens.push({ type: "op", op: "mod" });
      else if (name === "of" && tokens.at(-1)?.type === "pct") tokens.push({ type: "op", op: "*" });
      else if (Object.prototype.hasOwnProperty.call(SCALE, name) && tokens.at(-1)?.type === "num")
        tokens.at(-1).value *= SCALE[name];
      else throw new Error(`"${word[0]}" is not a number, function or constant I know.`);
      i += word[0].length;
      continue;
    }
    if ("+-*/^".includes(ch)) tokens.push({ type: "op", op: ch });
    else if (ch === "%") tokens.push({ type: "pct" });
    else if (ch === "(") {
      brackets.push(tokens.at(-1)?.type === "fn" ? "fn" : "group");
      tokens.push({ type: "lp" });
    } else if (ch === ")") {
      brackets.pop();
      tokens.push({ type: "rp" });
    } else if (ch === ",") tokens.push({ type: "comma" });
    else throw new Error(`"${ch}" is not allowed in an expression.`);
    i += 1;
  }
  return tokens;
}

/** Infix tokens to reverse Polish. */
function toRpn(tokens) {
  const out = [];
  const stack = [];
  const arity = [];
  let prev = null;
  const operandEnds = (t) => t && (t.type === "num" || t.type === "rp" || t.type === "pctdone");
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (t.type === "num") {
      if (operandEnds(prev)) throw new Error("Two numbers in a row: put an operator between them.");
      out.push(t);
      prev = t;
    } else if (t.type === "fn") {
      if (tokens[k + 1]?.type !== "lp")
        throw new Error(`${t.name} needs brackets, like ${t.name}(2).`);
      stack.push(t);
      prev = t;
    } else if (t.type === "pct") {
      if (!operandEnds(prev)) throw new Error("% must follow a number.");
      const next = tokens[k + 1];
      const between = next && (next.type === "num" || next.type === "lp" || next.type === "fn");
      if (between) {
        pushOp("mod");
        prev = { type: "op" };
      } else {
        const op = stack[stack.length - 1];
        const alone = !next || next.type !== "op" || next.op === "+" || next.op === "-";
        const ofLeft = alone && op?.type === "op" && /^[+-]$/.test(op.op) && !op.leftIsPercent;
        out.push({ type: ofLeft ? "pctof" : "pct" });
        prev = { type: "pctdone", percent: !ofLeft };
      }
    } else if (t.type === "op") {
      const unary = !operandEnds(prev);
      if (unary) {
        if (t.op === "+") {
          prev = { type: "op" };
          continue;
        }
        if (t.op !== "-") throw new Error(`"${t.op}" needs a number before it.`);
        stack.push({ type: "op", op: "neg" });
      } else pushOp(t.op);
      prev = { type: "op" };
    } else if (t.type === "lp") {
      if (operandEnds(prev)) throw new Error("Put an operator before the bracket, like 2*(3+4).");
      stack.push(t);
      arity.push(1);
      prev = t;
    } else if (t.type === "comma") {
      while (stack.length && stack[stack.length - 1].type !== "lp") out.push(stack.pop());
      if (!stack.length || !arity.length)
        throw new Error("A comma belongs inside a function's brackets.");
      arity[arity.length - 1] += 1;
      prev = { type: "op" };
    } else if (t.type === "rp") {
      if (prev && prev.type === "lp") throw new Error("The brackets are empty.");
      while (stack.length && stack[stack.length - 1].type !== "lp") out.push(stack.pop());
      if (!stack.length) throw new Error("A closing bracket has no opening one.");
      stack.pop();
      const count = arity.pop();
      if (stack.length && stack[stack.length - 1].type === "fn") {
        const fn = stack.pop();
        const [need] = FUNCTIONS[fn.name];
        if (need === 1 && count !== 1) throw new Error(`${fn.name} takes one number.`);
        if (need === 2 && count < 2) throw new Error(`${fn.name} takes two or more numbers.`);
        out.push({ type: "call", name: fn.name, count });
      } else if (count !== 1) throw new Error("A comma belongs inside a function's brackets.");
      prev = t;
    }
  }
  if (prev && !operandEnds(prev)) throw new Error("The expression ends too early.");
  while (stack.length) {
    const t = stack.pop();
    if (t.type === "lp" || t.type === "fn") throw new Error("A bracket is not closed.");
    out.push(t);
  }
  return out;

  function pushOp(op) {
    const cur = OPS[op];
    while (stack.length) {
      const top = stack[stack.length - 1];
      if (top.type !== "op") break;
      const o = OPS[top.op];
      if (o.prec > cur.prec || (o.prec === cur.prec && !cur.right)) out.push(stack.pop());
      else break;
    }
    stack.push({ type: "op", op, leftIsPercent: prev?.percent === true });
  }
}

function runRpn(rpn) {
  const stack = [];
  for (const t of rpn) {
    if (t.type === "num") stack.push(t.value);
    else if (t.type === "pct") stack.push(stack.pop() / 100);
    else if (t.type === "pctof") {
      const part = stack.pop();
      stack.push((stack[stack.length - 1] * part) / 100);
    } else if (t.type === "op") {
      const o = OPS[t.op];
      if (o.unary) stack.push(o.fn(stack.pop()));
      else {
        const b = stack.pop();
        const a = stack.pop();
        if (a === undefined || b === undefined) throw new Error("An operator is missing a number.");
        stack.push(o.fn(a, b));
      }
    } else if (t.type === "call") {
      const args = stack.splice(stack.length - t.count, t.count);
      stack.push(FUNCTIONS[t.name][1](...args));
    }
  }
  if (stack.length !== 1) throw new Error("The expression is not complete.");
  return stack[0];
}

/** Evaluate; throws a plain-language error for anything outside the grammar. */
function evaluate(source) {
  const value = runRpn(toRpn(tokenize(source)));
  if (Number.isNaN(value))
    throw new Error("The result is not a number (for example the square root of a negative).");
  if (!Number.isFinite(value))
    throw new Error("The result is infinite (for example a division by zero).");
  return value;
}

module.exports = { evaluate, tokenize, FUNCTIONS, CONSTANTS };
