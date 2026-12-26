/**
 * The files of an open item as the Code section edits them, and the whole pack that is written back. A tool is rebuilt
 * from its form (tool-model.ts); every other kind keeps its manifest as it is, which is a file of its own here, because
 * a workflow, an agent or an instruction skill may hold nothing else. Pure.
 */
import type { ToolPackContent } from "@/lib/friday/brain/tool-forge";
import { draftFromPack } from "../tools/tool-authoring";
import { buildCustomPack } from "../tools/tool-model";
import type { CapabilityKind } from "./capability-model";

/** The key of the manifest among the files; no file in a pack can have it. */
export const MANIFEST = ":manifest";

export type EditableFile = { key: string; label: string; text: string; size: number };

/** What the owner typed and has not saved, by file. */
export type Edits = Readonly<Record<string, string>>;

/** Main writes these itself: where an item came from, its test result, its switch. They are never shown or sent back. */
const OURS = [
  "source",
  "provenance",
  "verification",
  "installedAt",
  "updatedAt",
  "riskDerived",
  "files",
  "code",
  "enabled",
  "verified",
  "shadowedSwitches",
];

const ownManifest = (manifest: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(manifest).filter(([key]) => !OURS.includes(key)));

const mainName = (content: ToolPackContent): string => {
  const entry = content.manifest["entry"];
  if (typeof entry === "string" && entry) return entry;
  return content.language === "python" ? "main.py" : "index.cjs";
};

/** The files that can be read as text, the one that matters most first. */
export function editableFiles(content: ToolPackContent, kind: CapabilityKind): EditableFile[] {
  const main = mainName(content);
  const others = content.files
    .filter((file) => file.path !== main && typeof file.text === "string")
    .map((file) => ({
      key: file.path,
      label: file.path,
      text: file.text ?? "",
      size: file.size,
    }));
  const code = { key: main, label: main, text: content.code, size: content.code.length };
  if (kind === "tools") return [code, ...others];
  const text = JSON.stringify(ownManifest(content.manifest), null, 2);
  const manifest = { key: MANIFEST, label: "What it is (JSON)", text, size: text.length };
  if (content.code) return [code, manifest, ...others];
  // A skill written as instructions is its SKILL.md; without one, the manifest is all there is.
  const words = others.filter((file) => /^skill\.md$/i.test(file.key));
  return [...words, manifest, ...others.filter((file) => !words.includes(file))];
}

/** Files an edit cannot carry as text: writing the item again would lose them. */
export const heavyFiles = (content: ToolPackContent): string[] => {
  const main = mainName(content);
  return content.files
    .filter((file) => file.path !== main && typeof file.text !== "string")
    .map((file) => file.path);
};

/** The whole pack with the edits in it, ready for `writeToolPack`. */
export function editedPack(
  id: string,
  kind: CapabilityKind,
  content: ToolPackContent,
  edits: Edits,
): { ok: true; pack: Record<string, unknown> } | { ok: false; error: string } {
  const main = mainName(content);
  const code = edits[main] ?? content.code;
  const files = content.files
    .filter((file) => file.path !== main && typeof file.text === "string")
    .map((file) => ({ path: file.path, content: edits[file.path] ?? file.text ?? "" }));
  if (kind === "tools")
    return buildCustomPack(
      { ...draftFromPack(content), code },
      { id, manifest: content.manifest, files },
    );
  let manifest = ownManifest(content.manifest);
  const typed = edits[MANIFEST];
  if (typed !== undefined) {
    try {
      const parsed = JSON.parse(typed) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        return { ok: false, error: "What it is must stay one JSON object." };
      manifest = ownManifest(parsed as Record<string, unknown>);
    } catch (error) {
      return { ok: false, error: `That is not valid JSON: ${(error as Error).message}` };
    }
  }
  return {
    ok: true,
    pack: {
      ...manifest,
      tree: kind,
      id,
      enabled: false,
      ...(code ? { code } : {}),
      ...(files.length ? { files } : {}),
    },
  };
}
