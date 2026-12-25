/**
 * The one way the page writes a tool: main writes it with every switch off and the sandbox test runs before anything
 * turns on. A new version that fails leaves the previous one live, and the caller keeps the text the owner wrote.
 */
import { writeToolPack } from "@/lib/friday/brain/tool-forge";
import { describeVerification, verifyCapability } from "@/lib/friday/marketplace";

export type SaveResult =
  | { ok: true; id: string; version: string }
  /** The id is taken: nothing was written until the owner says so. */
  | { ok: false; exists: true; restored?: false; id: string; name: string; error: string }
  /** `written`: the copy that failed its test is installed, off. `restored`: the version before it is live again. */
  | {
      ok: false;
      exists?: false;
      written: boolean;
      restored: boolean;
      id: string;
      error: string;
    };

const verificationOf = (value: unknown): { ok: boolean; error: string } | null => {
  const row = (Array.isArray(value) ? value[0] : value) as
    { ok?: unknown; error?: unknown; guide?: unknown } | null | undefined;
  if (!row || typeof row !== "object" || typeof row.ok !== "boolean") return null;
  return { ok: row.ok, error: describeVerification(row as never) };
};

export async function saveTool(
  id: string,
  pack: Record<string, unknown>,
  options: { replace?: boolean; reason: string },
): Promise<SaveResult> {
  let written: Awaited<ReturnType<typeof writeToolPack>>;
  try {
    written = await writeToolPack(pack, options);
  } catch (failure) {
    return {
      ok: false,
      written: false,
      restored: false,
      id,
      error: failure instanceof Error ? failure.message : "The tool could not be written.",
    };
  }
  const at = written.id || id;
  const checked = verificationOf(written.verification);
  if (!written.ok) {
    if (written.exists)
      return {
        ok: false,
        exists: true,
        id: at,
        name: written.name || at,
        error: written.error || `${at} is already installed.`,
      };
    return {
      ok: false,
      written: false,
      restored: false,
      id: at,
      error:
        (checked && !checked.ok ? checked.error : "") ||
        written.error ||
        "The tool could not be written. Nothing was changed.",
    };
  }
  const answer = checked ? null : await verifyCapability(at);
  const verified = checked ?? verificationOf(answer);
  if (verified?.ok) return { ok: true, id: at, version: written.version ?? "" };
  const restored = Boolean((answer as { restored?: unknown } | null)?.restored);
  return {
    ok: false,
    written: !restored,
    restored,
    id: at,
    error: verified?.error || "The sandbox test gave no answer. The tool stays off.",
  };
}
