/**
 * Puts an item of a test workspace on FRIDAY's own record, as an install and its passed check do: the exact files it has
 * now may run. `status` "pending" is an item that came through FRIDAY and waits for its check.
 */
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const electron = (name: string) =>
  require_(path.resolve(import.meta.dirname, "../../../electron", name));

export function trustItem(workspaceRoot: string, id: string, status = "verified") {
  const trust = electron("capability-trust.cjs") as {
    setTrust: (root: string, id: string, row: unknown) => { ok: boolean };
  };
  const lifecycle = electron("tool-lifecycle.cjs") as {
    loadPack: (dir: string, tree: string, id: string) => { sha256?: string; derived?: string };
  };
  const pack = lifecycle.loadPack(
    path.join(workspaceRoot, ...id.split("/")),
    id.split("/")[0]!,
    id,
  );
  const { sha256, derived } = pack;
  return trust.setTrust(workspaceRoot, id, {
    status,
    sha256,
    risk: derived,
    at: 1,
    ...(status === "verified" ? { check: { status, sha256, tiers: { run: derived } } } : {}),
  });
}
