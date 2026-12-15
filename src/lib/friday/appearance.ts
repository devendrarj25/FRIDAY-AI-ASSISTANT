/**
 * FRIDAY · appearance application.
 *
 * The single place that turns saved preferences into what the window actually
 * looks like: color mode, accent, fonts, density and motion. Mounted once from
 * AppShell so the choice survives navigation and restarts instead of only
 * applying while the Settings page is open.
 *
 * Color mode (dark / daylight / match system) and accent (cyan / green /
 * orange / purple) are independent — picking an accent no longer overwrites
 * Daylight. Display font and body/chat font are also independent so headings
 * stay Orbitron while chat stays Rajdhani unless the owner changes them.
 *
 * FRIDAY Glass: Interface style (Futuristic Glass by default, or Classic, the
 * earlier look), Glass depth, Corner style, Ambient light, Ambient motion and
 * Button labels are applied here too, as data
 * attributes on <html> that src/styles.css reads. Classic adds no override,
 * so it is exactly the earlier look on the same tokens.
 *
 * `appearanceState()` is the pure description of what the document gets;
 * `applyAppearance()` only writes it, so tests can check every setting
 * without a browser.
 */
import { useEffect } from "react";
import { stackFor } from "./font-registry";
import { preferences } from "./preferences";
import { usePreferences } from "./use-preferences";

export type ColorMode = "dark" | "daylight" | "system";
export type AccentId = "cyan" | "green" | "orange" | "purple";

export const COLOR_MODES = [
  { id: "dark", label: "Dark" },
  { id: "daylight", label: "Daylight" },
  { id: "system", label: "Match system" },
] as const;

export const ACCENTS = [
  { id: "cyan", label: "Cyan", className: "" },
  { id: "green", label: "Green", className: "theme-green" },
  { id: "orange", label: "Orange", className: "theme-orange" },
  { id: "purple", label: "Purple", className: "theme-purple" },
] as const;

export const COLOR_COMBOS = [
  { id: "midnight-cyan", label: "Midnight cyan", mode: "dark", accent: "cyan" },
  { id: "midnight-green", label: "Forest", mode: "dark", accent: "green" },
  { id: "midnight-orange", label: "Ember", mode: "dark", accent: "orange" },
  { id: "midnight-purple", label: "Violet", mode: "dark", accent: "purple" },
  { id: "daylight-cyan", label: "Daylight cyan", mode: "daylight", accent: "cyan" },
  { id: "daylight-green", label: "Daylight forest", mode: "daylight", accent: "green" },
  { id: "daylight-orange", label: "Daylight ember", mode: "daylight", accent: "orange" },
  { id: "daylight-purple", label: "Daylight violet", mode: "daylight", accent: "purple" },
] as const;

const SANS = "ui-sans-serif, system-ui, sans-serif";

/**
 * Hindi and Hinglish are drawn in Noto Sans (bundled, with its Devanagari faces) when the chosen font has no Devanagari
 * of its own, instead of in whatever the PC happens to have.
 */
const HINDI_SAFE = `"Noto Sans Variable", ${SANS}`;

/** Headings / HUD labels. Shipped default is Orbitron. Every face is bundled with the app (see fonts.ts). */
export const DISPLAY_FONTS: Record<string, string> = {
  Orbitron: stackFor("Orbitron", `"Rajdhani", ${SANS}`),
  Rajdhani: stackFor("Rajdhani", `"Inter Tight Variable", ${SANS}`),
  "Space Grotesk": stackFor("Space Grotesk", HINDI_SAFE),
  Oxanium: stackFor("Oxanium", HINDI_SAFE),
  Inter: stackFor("Inter", HINDI_SAFE),
  "Inter Tight": stackFor("Inter Tight", HINDI_SAFE),
  "Exo 2": stackFor("Exo 2", `"Orbitron Variable", ${SANS}`),
  "System UI": SANS,
};

/** Body / chat. Shipped default is Rajdhani. Every face here is bundled too; Noto Sans and Rajdhani carry Devanagari. */
export const BODY_FONTS: Record<string, string> = {
  Rajdhani: stackFor("Rajdhani", `"Inter Tight Variable", ${SANS}`),
  Inter: stackFor("Inter", HINDI_SAFE),
  "Noto Sans": stackFor("Noto Sans", SANS),
  "Source Sans 3": stackFor("Source Sans 3", HINDI_SAFE),
  "DM Sans": stackFor("DM Sans", HINDI_SAFE),
  "Plus Jakarta Sans": stackFor("Plus Jakarta Sans", HINDI_SAFE),
  "Inter Tight": stackFor("Inter Tight", HINDI_SAFE),
  "Atkinson Hyperlegible": stackFor("Atkinson Hyperlegible", HINDI_SAFE),
  Lexend: stackFor("Lexend", HINDI_SAFE),
  "JetBrains Mono": stackFor("JetBrains Mono", "ui-monospace, monospace"),
  "System UI": SANS,
};

/** Union of every family Settings offers (tests + legacy single-font field). */
export const FONTS: Record<string, string> = { ...DISPLAY_FONTS, ...BODY_FONTS };

export const TEXT_SIZES = ["Small", "Normal", "Large", "Extra Large"] as const;
export const DENSITIES = ["Compact", "Normal", "Comfortable"] as const;

/** Text size as a percentage of the normal size. The four named sizes are 87.5, 100, 112.5 and 125 percent. */
export const TEXT_SCALE_MIN = 80;
export const TEXT_SCALE_MAX = 160;
export const TEXT_SIZE_PERCENT: Record<(typeof TEXT_SIZES)[number], number> = {
  Small: 87.5,
  Normal: 100,
  Large: 112.5,
  "Extra Large": 125,
};

/**
 * Line spacing, letter spacing, weight, chat size, small-text size and code font, each with a safe default.
 *
 * The default body weight is Medium (500), not Regular: Rajdhani's regular strokes are thin and, light on dark, look
 * thinner still. Guidance for dark interfaces is regular to medium for body text (WCAG asks only for contrast, but
 * thin weights fail it first); `Regular` stays a choice. Headings are Bold by default.
 */
export const LINE_SPACINGS = { Tight: "1.3", Normal: "", Relaxed: "1.65", Loose: "1.85" } as const;
export const LETTER_SPACINGS = { Normal: "", Wide: "0.02em", Wider: "0.04em" } as const;
export const TEXT_WEIGHTS = {
  Regular: "400",
  Medium: "500",
  Semibold: "600",
  Bold: "700",
} as const;
export const HEADING_WEIGHTS = {
  Medium: "500",
  Semibold: "600",
  Bold: "700",
  "Extra bold": "800",
} as const;
export const DEFAULT_TEXT_WEIGHT = "Medium";
export const DEFAULT_HEADING_WEIGHT = "Bold";
export const CHAT_TEXT_SIZES = { Match: 1, Small: 0.9, Large: 1.15, Larger: 1.3 } as const;
export const SMALL_TEXT_MODES = ["Standard", "Larger", "Largest"] as const;
export const CODE_FONTS: Record<string, string> = {
  "JetBrains Mono": stackFor("JetBrains Mono", "ui-monospace, monospace"),
  "Fira Code": stackFor("Fira Code", "ui-monospace, monospace"),
  "Source Code Pro": stackFor("Source Code Pro", "ui-monospace, monospace"),
  "System mono": 'ui-monospace, "Cascadia Mono", Consolas, "SF Mono", Menlo, monospace',
};

/**
 * Settings made before the heavier default (no `typographyVersion`) stored the old default, "Regular", for every owner
 * who never chose a weight. Such a copy means "the default", so it reads as the new default; the first time the owner
 * changes any text setting the version is written and their choice, Regular included, is kept as it is.
 */
export const TYPOGRAPHY_VERSION = "2";
export function effectiveTextWeight(fields: Record<string, string>): keyof typeof TEXT_WEIGHTS {
  const stored = fields["textWeight"];
  const named =
    stored !== undefined && Object.prototype.hasOwnProperty.call(TEXT_WEIGHTS, stored)
      ? (stored as keyof typeof TEXT_WEIGHTS)
      : DEFAULT_TEXT_WEIGHT;
  if (named === "Regular" && fields["typographyVersion"] !== TYPOGRAPHY_VERSION) {
    return DEFAULT_TEXT_WEIGHT;
  }
  return named;
}

const pick = <T extends Record<string, unknown>>(
  table: T,
  value: string | undefined,
  fallback: keyof T,
): keyof T =>
  value !== undefined && Object.prototype.hasOwnProperty.call(table, value)
    ? (value as keyof T)
    : fallback;

/** The text size as a percentage: a custom value when one is set and in range, else the named size. */
export function resolveTextScale(fields: Record<string, string>): {
  percent: number;
  custom: boolean;
} {
  const raw = Number(fields["textScale"]);
  if (fields["textScale"] && Number.isFinite(raw)) {
    return {
      percent: Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, Math.round(raw))),
      custom: true,
    };
  }
  const named = fields["textSize"] as (typeof TEXT_SIZES)[number] | undefined;
  return { percent: (named && TEXT_SIZE_PERCENT[named]) || 100, custom: false };
}

/** Interface style. Classic is the earlier look, kept as a safe fallback. */
export const UI_STYLES = [
  { id: "glass", label: "Futuristic Glass" },
  { id: "classic", label: "Classic" },
] as const;
export type UiStyle = (typeof UI_STYLES)[number]["id"];

/** How much glass: translucency, highlight and blur strength. */
export const GLASS_DEPTHS = ["Subtle", "Balanced", "Rich"] as const;
export type GlassDepth = (typeof GLASS_DEPTHS)[number];

/** Corner style (glass only): how round panels, controls and bubbles are. */
export const CORNER_STYLES = ["Round", "Medium", "Sharp"] as const;
export type CornerStyle = (typeof CORNER_STYLES)[number];

/** Ambient light (glass only): the soft colored lights behind every page. */
export const AMBIENT_LIGHTS = ["Off", "Soft", "Vivid"] as const;
export type AmbientLight = (typeof AMBIENT_LIGHTS)[number];

/** Ambient motion (glass only): a slow drift of those lights. Off by default. */
export const AMBIENT_MOTIONS = ["Off", "On"] as const;
export type AmbientMotion = (typeof AMBIENT_MOTIONS)[number];

/** Compact icon controls: label on hover, always shown, or icons only. */
export const BUTTON_LABEL_MODES = [
  { id: "hover", label: "On hover" },
  { id: "always", label: "Always" },
  { id: "icons", label: "Icons only" },
] as const;
export type ButtonLabelMode = (typeof BUTTON_LABEL_MODES)[number]["id"];

/** Legacy theme buttons — Dark first so existing tests and old prefs still parse. */
export const THEMES = [
  { id: "", label: "Dark" },
  { id: "theme-green", label: "Green" },
  { id: "theme-orange", label: "Orange" },
  { id: "theme-purple", label: "Purple" },
  { id: "theme-daylight", label: "Daylight" },
] as const;

export const THEME_IDS = ["theme-daylight", "theme-green", "theme-orange", "theme-purple"] as const;

const ACCENT_IDS: readonly AccentId[] = ACCENTS.map((item) => item.id);
const COLOR_MODE_IDS: readonly ColorMode[] = COLOR_MODES.map((item) => item.id);

type AppearancePrefs = {
  theme: string;
  toggles: Record<string, boolean>;
  fields: Record<string, string>;
};

export function resolveColorMode(prefs: AppearancePrefs): ColorMode {
  const field = prefs.fields["colorMode"];
  if ((COLOR_MODE_IDS as readonly string[]).includes(field ?? "")) return field as ColorMode;
  if (prefs.toggles["followSystem"] === true) return "system";
  if (prefs.theme === "theme-daylight") return "daylight";
  return "dark";
}

export function resolveAccent(prefs: AppearancePrefs): AccentId {
  const field = prefs.fields["accent"];
  if ((ACCENT_IDS as readonly string[]).includes(field ?? "")) return field as AccentId;
  if (prefs.theme === "theme-green") return "green";
  if (prefs.theme === "theme-orange") return "orange";
  if (prefs.theme === "theme-purple") return "purple";
  return "cyan";
}

export function resolveUiStyle(prefs: AppearancePrefs): UiStyle {
  return prefs.fields["uiStyle"] === "classic" ? "classic" : "glass";
}

export function resolveGlassDepth(prefs: AppearancePrefs): GlassDepth {
  const value = prefs.fields["glassDepth"];
  return (GLASS_DEPTHS as readonly string[]).includes(value ?? "")
    ? (value as GlassDepth)
    : "Balanced";
}

export function resolveCornerStyle(prefs: AppearancePrefs): CornerStyle {
  const value = prefs.fields["cornerStyle"];
  return (CORNER_STYLES as readonly string[]).includes(value ?? "")
    ? (value as CornerStyle)
    : "Round";
}

export function resolveAmbientLight(prefs: AppearancePrefs): AmbientLight {
  const value = prefs.fields["ambientLight"];
  return (AMBIENT_LIGHTS as readonly string[]).includes(value ?? "")
    ? (value as AmbientLight)
    : "Vivid";
}

export function resolveAmbientMotion(prefs: AppearancePrefs): AmbientMotion {
  return prefs.fields["ambientMotion"] === "On" ? "On" : "Off";
}

export function resolveButtonLabels(prefs: AppearancePrefs): ButtonLabelMode {
  const value = prefs.fields["buttonLabels"];
  return value === "always" || value === "icons" ? value : "hover";
}

export function accentClassFor(accent: AccentId): string {
  return ACCENTS.find((item) => item.id === accent)?.className ?? "";
}

export function legacyThemeFor(mode: ColorMode, accent: AccentId): string {
  const accentClass = accentClassFor(accent);
  if (accentClass) return accentClass;
  return mode === "daylight" ? "theme-daylight" : "";
}

export function activeComboId(prefs: AppearancePrefs): string | null {
  const mode = resolveColorMode(prefs);
  const accent = resolveAccent(prefs);
  if (mode === "system") return null;
  return COLOR_COMBOS.find((combo) => combo.mode === mode && combo.accent === accent)?.id ?? null;
}

function panelOpacityPercent(raw: string | undefined): number {
  if (!raw || raw === "92") return 100;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 100;
  return Math.min(100, Math.max(55, parsed));
}

export function persistColorMode(mode: ColorMode): void {
  preferences.setField("colorMode", mode);
  preferences.setToggle("followSystem", mode === "system");
  const accent = resolveAccent(preferences.getSnapshot());
  preferences.setTheme(legacyThemeFor(mode, accent));
}

export function persistAccent(accent: AccentId): void {
  preferences.setField("accent", accent);
  const mode = resolveColorMode(preferences.getSnapshot());
  preferences.setTheme(legacyThemeFor(mode, accent));
}

export function persistColorCombo(combo: (typeof COLOR_COMBOS)[number]): void {
  preferences.setField("colorMode", combo.mode);
  preferences.setField("accent", combo.accent);
  preferences.setToggle("followSystem", false);
  preferences.setTheme(legacyThemeFor(combo.mode, combo.accent));
}

/** Every text setting back to its default. The named size and the two fonts are reset by the caller above. */
export function resetTextPreferences(): void {
  for (const [key, value] of Object.entries({
    textScale: "",
    lineSpacing: "Normal",
    letterSpacing: "Normal",
    textWeight: DEFAULT_TEXT_WEIGHT,
    headingWeight: DEFAULT_HEADING_WEIGHT,
    typographyVersion: TYPOGRAPHY_VERSION,
    chatTextSize: "Match",
    smallText: "Standard",
    codeFont: "JetBrains Mono",
  })) {
    preferences.setField(key, value);
  }
}

export function resetAppearancePreferences(): void {
  preferences.setTheme("");
  preferences.setField("colorMode", "dark");
  preferences.setField("accent", "cyan");
  preferences.setField("font", "Orbitron");
  preferences.setField("bodyFont", "Rajdhani");
  preferences.setField("density", "Normal");
  preferences.setField("textSize", "Normal");
  resetTextPreferences();
  preferences.setField("bubbleStyle", "Compact");
  preferences.setField("graphicIntensity", "70");
  preferences.setField("panelOpacity", "100");
  preferences.setField("uiStyle", "glass");
  preferences.setField("glassDepth", "Balanced");
  preferences.setField("cornerStyle", "Round");
  preferences.setField("ambientLight", "Vivid");
  preferences.setField("ambientMotion", "Off");
  preferences.setField("buttonLabels", "hover");
  preferences.setToggle("circuit", true);
  preferences.setToggle("glow", true);
  preferences.setToggle("scanlines", true);
  preferences.setToggle("animations", true);
  preferences.setToggle("blur", true);
  preferences.setToggle("gpuRender", true);
  preferences.setToggle("reduceMotion", false);
  preferences.setToggle("highContrast", true);
  preferences.setToggle("followSystem", false);
  preferences.setToggle("chatTimestamps", false);
}

/**
 * Whether the window is drawn by the processor and not the card (the hardware profile or `gpu:status` say so). It
 * switches the same `no-gpu` look as the stored GPU render toggle, without ever changing that stored choice.
 */
let softwareRendering = false;

export function setSoftwareRendering(on: boolean): void {
  if (softwareRendering === on) return;
  softwareRendering = on;
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle(
    "no-gpu",
    on || preferences.getSnapshot().toggles["gpuRender"] === false,
  );
}

/**
 * Everything the document gets for these preferences. Pure; no DOM. `software` is the window's rendering as the page
 * knows it now (see setSoftwareRendering).
 */
export function appearanceState(
  prefs: AppearancePrefs,
  systemLight = false,
  software = softwareRendering,
) {
  const mode = resolveColorMode(prefs);
  const accent = resolveAccent(prefs);
  const daylight = mode === "daylight" || (mode === "system" && systemLight);
  const accentClass = accentClassFor(accent);
  const displayName = prefs.fields["font"] || "Orbitron";
  const bodyName = prefs.fields["bodyFont"] || "Rajdhani";
  const graphicIntensity = Number(prefs.fields["graphicIntensity"] ?? "70");
  const scale = resolveTextScale(prefs.fields);
  const lineSpacing = pick(LINE_SPACINGS, prefs.fields["lineSpacing"], "Normal");
  const letterSpacing = pick(LETTER_SPACINGS, prefs.fields["letterSpacing"], "Normal");
  const textWeight = effectiveTextWeight(prefs.fields);
  const headingWeight = pick(
    HEADING_WEIGHTS,
    prefs.fields["headingWeight"],
    DEFAULT_HEADING_WEIGHT,
  );
  const chatSize = pick(CHAT_TEXT_SIZES, prefs.fields["chatTextSize"], "Match");
  const codeFont = pick(CODE_FONTS, prefs.fields["codeFont"], "JetBrains Mono");
  return {
    themeClasses: [daylight ? "theme-daylight" : "", accentClass].filter(Boolean),
    classes: {
      "no-motion": prefs.toggles["animations"] === false || prefs.toggles["reduceMotion"] === true,
      "no-glow": prefs.toggles["glow"] === false,
      "no-scanlines": prefs.toggles["scanlines"] === false,
      "high-contrast": prefs.toggles["highContrast"] !== false,
      "no-circuit": prefs.toggles["circuit"] === false,
      "no-gpu": prefs.toggles["gpuRender"] === false || software,
      // Stored as toggles.blur; styles.css switches off every backdrop-blur.
      "no-blur": prefs.toggles["blur"] === false,
    },
    dataset: {
      colorMode: mode,
      accent,
      density: prefs.fields["density"] ?? "Normal",
      textSize: prefs.fields["textSize"] ?? "Normal",
      // "on" when a custom percentage replaces the named size; styles.css reads --friday-text-scale then.
      textCustom: scale.custom ? "on" : "off",
      lineSpacing,
      letterSpacing,
      textWeight,
      headingWeight,
      smallText: pick(
        Object.fromEntries(SMALL_TEXT_MODES.map((mode) => [mode, mode])),
        prefs.fields["smallText"],
        "Standard",
      ) as string,
      uiStyle: resolveUiStyle(prefs),
      glassDepth: resolveGlassDepth(prefs),
      cornerStyle: resolveCornerStyle(prefs),
      ambientLight: resolveAmbientLight(prefs),
      ambientMotion: resolveAmbientMotion(prefs),
      buttonLabels: resolveButtonLabels(prefs),
    },
    vars: {
      "--font-display": DISPLAY_FONTS[displayName] ?? FONTS[displayName] ?? null,
      "--font-sans": BODY_FONTS[bodyName] ?? FONTS[bodyName] ?? null,
      "--font-mono": CODE_FONTS[codeFont as string] ?? null,
      "--friday-text-scale": scale.custom ? String(scale.percent / 100) : null,
      "--friday-line-height": LINE_SPACINGS[lineSpacing] || null,
      "--friday-letter-spacing": LETTER_SPACINGS[letterSpacing] || null,
      "--friday-body-weight": TEXT_WEIGHTS[textWeight],
      "--friday-heading-weight": HEADING_WEIGHTS[headingWeight],
      "--friday-chat-scale": chatSize === "Match" ? null : String(CHAT_TEXT_SIZES[chatSize]),
      "--friday-panel-opacity": String(panelOpacityPercent(prefs.fields["panelOpacity"]) / 100),
      "--friday-graphic-intensity": String(
        Math.min(100, Math.max(0, Number.isFinite(graphicIntensity) ? graphicIntensity : 70)) / 100,
      ),
    } as Record<string, string | null>,
  };
}

export function applyAppearance(prefs: AppearancePrefs): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const systemLight =
    resolveColorMode(prefs) === "system" &&
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-color-scheme: light)").matches;
  const state = appearanceState(prefs, systemLight);

  THEME_IDS.forEach((id) => root.classList.remove(id));
  state.themeClasses.forEach((id) => root.classList.add(id));
  for (const [key, value] of Object.entries(state.dataset)) root.dataset[key] = value;
  for (const [name, value] of Object.entries(state.vars)) {
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  }
  root.classList.toggle("no-motion", state.classes["no-motion"]);
  root.classList.toggle("no-glow", state.classes["no-glow"]);
  root.classList.toggle("no-scanlines", state.classes["no-scanlines"]);
  root.classList.toggle("high-contrast", state.classes["high-contrast"]);
  root.classList.toggle("no-circuit", state.classes["no-circuit"]);
  root.classList.toggle("no-gpu", state.classes["no-gpu"]);
  root.classList.toggle("no-blur", state.classes["no-blur"]);
}

/* ------------------------------------------------------------- contrast */

/** oklch(L C H) → linear sRGB through the published OKLab matrices. */
export function oklchToLinearRgb(l: number, c: number, h: number): [number, number, number] {
  const hr = (h * Math.PI) / 180;
  const a = c * Math.cos(hr);
  const b = c * Math.sin(hr);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;
  const L = l_ ** 3;
  const M = m_ ** 3;
  const S = s_ ** 3;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return [
    clamp(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S),
    clamp(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S),
    clamp(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S),
  ];
}

/** Parse "oklch(0.79 0.15 213)" (alpha ignored). Null when it is not oklch. */
export function parseOklch(value: string): [number, number, number] | null {
  const m = /oklch\(\s*([\d.]+%?)\s+([\d.]+)\s+([\d.]+)/.exec(value);
  if (!m) return null;
  const raw = m[1] ?? "0";
  const l = raw.endsWith("%") ? Number(raw.slice(0, -1)) / 100 : Number(raw);
  return [l, Number(m[2]), Number(m[3])];
}

function luminance(color: [number, number, number]): number {
  const [r, g, b] = oklchToLinearRgb(...color);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two oklch colors (1 to 21). */
export function contrastRatio(a: string, b: string): number {
  const ca = parseOklch(a);
  const cb = parseOklch(b);
  if (!ca || !cb) return 0;
  const la = luminance(ca);
  const lb = luminance(cb);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const encodeSrgb = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const decodeSrgb = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/**
 * Contrast of a colour drawn at `alpha` (0 to 1) over a background, which is what a faded text utility such as
 * text-primary/70 really shows. The blend happens on the encoded sRGB values, as a browser composites it.
 */
export function contrastWithAlpha(fg: string, bg: string, alpha: number): number {
  const f = parseOklch(fg);
  const b = parseOklch(bg);
  if (!f || !b) return 0;
  const fgRgb = oklchToLinearRgb(...f).map(encodeSrgb);
  const bgRgb = oklchToLinearRgb(...b).map(encodeSrgb);
  const mixed = fgRgb.map((value, i) => value * alpha + (bgRgb[i] ?? 0) * (1 - alpha));
  const lum = (c: number[]) =>
    0.2126 * decodeSrgb(c[0] ?? 0) +
    0.7152 * decodeSrgb(c[1] ?? 0) +
    0.0722 * decodeSrgb(c[2] ?? 0);
  const la = lum(mixed);
  const lb = lum(bgRgb);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Keeps the live document in sync with saved appearance preferences. */
export function useAppearance(): void {
  const prefs = usePreferences();
  useEffect(() => {
    applyAppearance(prefs);
    if (resolveColorMode(prefs) !== "system" || typeof window === "undefined") return;
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => applyAppearance(prefs);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [prefs]);
}
