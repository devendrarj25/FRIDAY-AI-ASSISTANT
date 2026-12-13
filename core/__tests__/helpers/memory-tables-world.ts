/**
 * A stand-in for the saved state and the kernel's schema-v2 tables (`memstore.<table>.upsert|list|remove`), so a test
 * can restart the "app" (a new object over the same saved state) and take the kernel down. No network, no clock.
 */
import type { TableDeps } from "../../../src/lib/friday/self/memory-tables";

export type TableWorld = {
  deps: TableDeps;
  saved: Map<string, unknown>;
  kernel: Map<string, Map<string, Record<string, unknown>>>;
  calls: string[];
  /** The runbook files last sent to the Markdown mirror (`memmirror.runbooks`). */
  mirrored: { runbooks: Array<Record<string, unknown>> };
  state: { down: boolean };
};

const KEYS: Record<string, string> = { people: "id", commitments: "id", runbooks: "app_id" };

export function makeTableWorld(): TableWorld {
  const saved = new Map<string, unknown>();
  const kernel = new Map<string, Map<string, Record<string, unknown>>>();
  const calls: string[] = [];
  const state = { down: false };
  const mirrored = { runbooks: [] as Array<Record<string, unknown>> };
  const table = (name: string) => {
    if (!kernel.has(name)) kernel.set(name, new Map());
    return kernel.get(name)!;
  };
  const deps: TableDeps = {
    load: <T>(key: string) =>
      saved.has(key) ? (JSON.parse(JSON.stringify(saved.get(key))) as T) : null,
    save: (key, value) => void saved.set(key, JSON.parse(JSON.stringify(value))),
    call: async (method, params = {}) => {
      if (state.down) return null;
      calls.push(method);
      if (method === "memmirror.runbooks") {
        mirrored.runbooks = (params["runbooks"] as Array<Record<string, unknown>>) ?? [];
        return { ok: true };
      }
      const [, name, op] = method.split(".");
      if (!name || !(name in KEYS)) return null;
      const rows = table(name);
      const key = KEYS[name]!;
      if (op === "upsert") {
        for (const row of (params["rows"] as Array<Record<string, unknown>>) ?? [])
          rows.set(String(row[key]), JSON.parse(JSON.stringify(row)));
        return { ok: true, count: rows.size };
      }
      if (op === "remove") {
        for (const id of (params["ids"] as string[]) ?? []) rows.delete(id);
        return { ok: true, count: rows.size };
      }
      if (op === "list") return { ok: true, total: rows.size, rows: [...rows.values()] };
      return null;
    },
  };
  return { deps, saved, kernel, calls, mirrored, state };
}
