/**
 * useSyncExternalStore compares each getSnapshot() result with Object.is. A getSnapshot that builds a new object, array
 * or Map on every call makes React see a change on every render and loop. This static audit reads every call under
 * src/ and fails when its getSnapshot (or getServerSnapshot) returns a fresh value.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../../src");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) out.push(full);
  }
  return out;
}

const FRESH_CALLS = new Set([
  "map",
  "filter",
  "slice",
  "concat",
  "flatMap",
  "entries",
  "keys",
  "values",
  "from",
  "assign",
  "fromEntries",
  "toSorted",
  "toReversed",
]);

/** True when evaluating the expression builds a new object, array or collection. */
export function isFreshValue(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node))
    return isFreshValue(node.expression);
  if (ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node)) return true;
  if (ts.isNewExpression(node)) return true;
  if (ts.isConditionalExpression(node))
    return isFreshValue(node.whenTrue) || isFreshValue(node.whenFalse);
  if (ts.isBinaryExpression(node)) return isFreshValue(node.left) || isFreshValue(node.right);
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression))
    return FRESH_CALLS.has(node.expression.name.text);
  return false;
}

function returnsOf(fn: ts.FunctionLikeDeclaration): ts.Expression[] {
  const body = fn.body;
  if (!body) return [];
  if (!ts.isBlock(body)) return [body];
  const out: ts.Expression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node) && node !== fn) return;
    if (ts.isReturnStatement(node) && node.expression) out.push(node.expression);
    ts.forEachChild(node, visit);
  };
  visit(body);
  return out;
}

export function freshSnapshotCalls(code: string): string[] {
  const source = ts.createSourceFile(
    "x.tsx",
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const named = new Map<string, ts.FunctionLikeDeclaration>();
  source.forEachChild((node) => {
    if (ts.isFunctionDeclaration(node) && node.name) named.set(node.name.text, node);
    if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        const init = decl.initializer;
        if (
          ts.isIdentifier(decl.name) &&
          init &&
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
        )
          named.set(decl.name.text, init);
      }
    }
  });
  const bad: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "useSyncExternalStore"
    ) {
      for (const arg of node.arguments.slice(1, 3)) {
        let fn: ts.FunctionLikeDeclaration | undefined;
        if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) fn = arg;
        else if (ts.isIdentifier(arg)) fn = named.get(arg.text);
        if (fn && returnsOf(fn).some(isFreshValue)) {
          bad.push(arg.getText(source).slice(0, 80));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return bad;
}

describe("useSyncExternalStore getSnapshot never builds a new value", () => {
  it("flags a fresh object, array, Map or mapped list", () => {
    const code = (snap: string) =>
      `import { useSyncExternalStore } from "react"; useSyncExternalStore(sub, ${snap});`;
    expect(freshSnapshotCalls(code("() => ({ a: 1 })"))).toHaveLength(1);
    expect(freshSnapshotCalls(code("() => [1, 2]"))).toHaveLength(1);
    expect(freshSnapshotCalls(code("() => new Map()"))).toHaveLength(1);
    expect(freshSnapshotCalls(code("() => store.items.filter(Boolean)"))).toHaveLength(1);
    expect(freshSnapshotCalls(code("() => { return { ...store.get() }; }"))).toHaveLength(1);
    expect(
      freshSnapshotCalls(
        `const snap = () => store.list().map((x) => x); useSyncExternalStore(sub, snap);`,
      ),
    ).toHaveLength(1);
  });

  it("accepts a stored value, a primitive and a method of a store", () => {
    const code = (snap: string) => `useSyncExternalStore(sub, ${snap});`;
    expect(freshSnapshotCalls(code("() => store.getSnapshot().open"))).toEqual([]);
    expect(freshSnapshotCalls(code("store.getSnapshot"))).toEqual([]);
    expect(freshSnapshotCalls(code("() => store.value"))).toEqual([]);
    expect(freshSnapshotCalls(code("() => true"))).toEqual([]);
  });

  it("holds for every call in src", () => {
    const found: string[] = [];
    for (const file of walk(root)) {
      const text = fs.readFileSync(file, "utf8");
      if (!text.includes("useSyncExternalStore(")) continue;
      for (const snap of freshSnapshotCalls(text)) {
        found.push(`${path.relative(root, file).split(path.sep).join("/")}: ${snap}`);
      }
    }
    expect(found).toEqual([]);
  });
});
