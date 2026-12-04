import manifestJson from "../../../config/toolchain-manifest.json";

export type PackTier = "bundled" | "on-demand" | "external";

/**
 * One pack of config/toolchain-manifest.json: which pack ships and which tool-sources row it comes from. The version,
 * digest, size and address are not in the file; the build resolves them and records them in cache/toolchain-packs.json,
 * and electron/toolchain-pack.cjs fills them in (`null` until it has run).
 */
export type ToolPack = {
  id: string;
  name: string;
  sourceRow: string;
  role: string;
  required: boolean;
  file?: string;
  license: string;
  tier: PackTier;
  entry: string;
  kind: string;
  version?: string | null;
  sha256?: string | null;
  bytes?: number | null;
  url?: string | null;
  digestSource?: string | null;
};

export type ToolchainManifest = {
  checked: string;
  budgetBytes: number;
  budgetReason: string;
  packs: ToolPack[];
};

const HEX64 = /^[a-f0-9]{64}$/;

export function isCopyleft(license: string): boolean {
  return /GPL|LGPL/i.test(license);
}

export function toolchainManifest(): ToolchainManifest {
  return manifestJson as ToolchainManifest;
}

export function validateManifest(manifest: ToolchainManifest): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  let bundled = 0;
  if (!Number.isFinite(manifest.budgetBytes) || manifest.budgetBytes <= 0) {
    errors.push("budget");
  }
  for (const pack of manifest.packs) {
    if (!pack.id || seen.has(pack.id)) errors.push(`id ${pack.id}`);
    seen.add(pack.id);
    if (!pack.sourceRow) errors.push(`source ${pack.id}`);
    // A resolved field is checked when it is there; a pack the build has not resolved yet is not an error.
    if (pack.sha256 != null && !HEX64.test(pack.sha256)) errors.push(`hash ${pack.id}`);
    if (!pack.license) errors.push(`license ${pack.id}`);
    if (pack.bytes != null && (!Number.isFinite(pack.bytes) || pack.bytes <= 0))
      errors.push(`bytes ${pack.id}`);
    if (pack.url != null && !/^https:\/\//.test(pack.url)) errors.push(`url ${pack.id}`);
    if (!pack.entry || pack.entry.includes("..")) errors.push(`entry ${pack.id}`);
    if (pack.tier === "bundled" && isCopyleft(pack.license))
      errors.push(`copyleft bundled ${pack.id}`);
    if (pack.tier === "bundled") bundled += pack.bytes ?? 0;
  }
  if (bundled > manifest.budgetBytes) errors.push("over budget");
  return errors;
}

export function bundledBytes(manifest: ToolchainManifest = toolchainManifest()): number {
  return manifest.packs
    .filter((pack) => pack.tier === "bundled")
    .reduce((sum, pack) => sum + (pack.bytes ?? 0), 0);
}

export function packById(
  id: string,
  manifest: ToolchainManifest = toolchainManifest(),
): ToolPack | null {
  return manifest.packs.find((pack) => pack.id === id) ?? null;
}

export function licenseNotices(manifest: ToolchainManifest = toolchainManifest()): string {
  const lines = [
    "FRIDAY toolchain and speech pack notices",
    `Checked ${manifest.checked}. Bundled bytes ${bundledBytes(manifest)}. Budget ${manifest.budgetBytes}.`,
    "",
  ];
  for (const pack of manifest.packs) {
    lines.push(pack.version ? `${pack.name} ${pack.version}` : pack.name);
    lines.push(`License: ${pack.license}`);
    lines.push(`Source: ${pack.url ?? `tool-sources row ${pack.sourceRow}`}`);
    if (pack.sha256) lines.push(`SHA-256: ${pack.sha256}`);
    if (pack.bytes != null) lines.push(`Bytes: ${pack.bytes}`);
    lines.push(`Tier: ${pack.tier}`);
    lines.push("");
  }
  return lines.join("\n");
}

export type EnvPreference = "bundled-first" | "on-demand-first" | "system-first";

/**
 * A PATH for one FRIDAY shell. The process environment is not changed.
 * Order follows the owner's preference. Missing directories are skipped.
 */
export function isolatedEnv(input: {
  root: string;
  present: Record<string, string>;
  systemPath?: string;
  preference?: EnvPreference;
}): { PATH: string; FRIDAY_TOOLCHAIN: "1"; entries: string[] } {
  const preference = input.preference ?? "bundled-first";
  const manifest = toolchainManifest();
  const rank = (tier: PackTier) => {
    if (preference === "system-first")
      return tier === "external" ? 0 : tier === "on-demand" ? 1 : 2;
    if (preference === "on-demand-first")
      return tier === "on-demand" ? 0 : tier === "bundled" ? 1 : 2;
    return tier === "bundled" ? 0 : tier === "on-demand" ? 1 : 2;
  };
  const dirs: string[] = [];
  const ordered = [...manifest.packs].sort((a, b) => rank(a.tier) - rank(b.tier));
  for (const pack of ordered) {
    const dir = input.present[pack.id];
    if (dir) dirs.push(dir);
  }
  if (input.systemPath) dirs.push(input.systemPath);
  return { PATH: dirs.join(";"), FRIDAY_TOOLCHAIN: "1", entries: dirs };
}

export function explainTool(id: string, present: boolean): string {
  const pack = packById(id);
  if (!pack) return `${id} is not in the toolchain manifest.`;
  const where = present ? "this copy is on disk" : "this copy is not on disk yet";
  const named = pack.version ? `${pack.name} ${pack.version}` : pack.name;
  return `${named} is ${pack.tier}. ${where}. License ${pack.license}.`;
}

export type DoctorRow = {
  id: string;
  label: string;
  group: string;
  status: "Ready" | "Warning" | "Missing" | "Error";
  detail: string;
  fixable: false;
  /** Bundled packs are a fallback and on-demand packs are extras: never a critical gap. */
  optional?: boolean;
};

export function toolchainDoctorRows(
  present: Record<string, boolean> = {},
  verified?: Record<string, boolean>,
): DoctorRow[] {
  return toolchainManifest().packs.map((pack) => {
    const here = present[pack.id] === true;
    const proved = verified ? verified[pack.id] === true : here;
    const status = here && proved ? "Ready" : here ? "Warning" : "Missing";
    const detail =
      here && !proved
        ? `${pack.name} is on disk and has not been verified by running it.`
        : explainTool(pack.id, here && proved);
    return {
      id: `toolchain:${pack.id}`,
      label: pack.name,
      group: "Toolchain",
      status,
      detail,
      fixable: false,
      optional: true,
    };
  });
}

export function toolchainDriftRows(installed: Record<string, string> = {}): DoctorRow[] {
  return toolchainManifest().packs.map((pack) => {
    const have = installed[pack.id];
    // A pack the build has not resolved has no expected version, so it cannot have drifted from one.
    const drifted = Boolean(have) && Boolean(pack.version) && have !== pack.version;
    return {
      id: `toolchain-drift:${pack.id}`,
      label: pack.name,
      group: "Toolchain",
      status: drifted ? "Warning" : have ? "Ready" : "Missing",
      detail: drifted
        ? `${pack.name} is ${have}; the build resolved ${pack.version}.`
        : have
          ? `${pack.name} ${have} is on disk.`
          : explainTool(pack.id, false),
      fixable: false,
    };
  });
}
