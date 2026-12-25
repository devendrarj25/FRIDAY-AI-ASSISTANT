// FRIDAY · tools/media/creator-kit · lib/captions
//
// Styled captions as an ASS file: a named font that draws Hindi, a few looks, sizes that follow the picture. A caption's
// own text can never switch the style: braces and backslashes, which ASS reads as commands, are written as other signs.

const HINDI = /[\u0900-\u097f]/;
/** `colour`, `outline` and `back` are ASS colours: &HAABBGGRR. `border` 3 is a box behind the words. */
const STYLES = {
  classic: {
    colour: "&H00FFFFFF",
    outline: "&H00000000",
    back: "&H80000000",
    border: 1,
    edge: 0.055,
    shadow: 0.02,
    bold: 0,
  },
  bold: {
    colour: "&H00FFFFFF",
    outline: "&H00000000",
    back: "&H00000000",
    border: 1,
    edge: 0.09,
    shadow: 0,
    bold: -1,
  },
  yellow: {
    colour: "&H0000E5FF",
    outline: "&H00000000",
    back: "&H80000000",
    border: 1,
    edge: 0.075,
    shadow: 0.02,
    bold: -1,
  },
  box: {
    colour: "&H00FFFFFF",
    outline: "&H50000000",
    back: "&H50000000",
    border: 3,
    edge: 0.18,
    shadow: 0,
    bold: 0,
  },
};
const SIZES = { small: 0.042, medium: 0.054, large: 0.072 };
const ALIGN = { bottom: 2, middle: 5, top: 8 };

const stamp = (seconds) => {
  const cs = Math.max(0, Math.round(seconds * 100));
  const p = (n) => String(n).padStart(2, "0");
  return `${Math.floor(cs / 360000)}:${p(Math.floor(cs / 6000) % 60)}:${p(Math.floor(cs / 100) % 60)}.${p(cs % 100)}`;
};
const plain = (text) =>
  String(text)
    .replace(/\\/g, "\u29f5")
    .replace(/\{/g, "(")
    .replace(/\}/g, ")")
    .replace(/[\u0000-\u001f]/g, " ");

/** Windows ships Nirmala UI for Hindi; elsewhere Noto is the usual one. */
const fontFor = (hindi, platform) =>
  hindi ? (platform === "win32" ? "Nirmala UI" : "Noto Sans Devanagari") : "Arial";

/** The words over at most two lines, none wider than `max` letters where the words allow it. */
function wrap(text, max) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const total = words.join(" ").length;
  if (total <= max) return [words.join(" ")];
  // Two lines of about the same length read best.
  let best = null;
  for (let i = 1; i < words.length; i += 1) {
    const a = words.slice(0, i).join(" ").length;
    const longest = Math.max(a, total - a - 1);
    if (!best || longest < best.longest) best = { i, longest };
  }
  return best
    ? [words.slice(0, best.i).join(" "), words.slice(best.i).join(" ")]
    : [words.join(" ")];
}

function toAss(
  cues,
  {
    width = 1920,
    height = 1080,
    style = "bold",
    size = "medium",
    position = "bottom",
    font,
    platform = process.platform,
  } = {},
) {
  const look = STYLES[style] || STYLES.bold;
  const hindi = cues.some((cue) => HINDI.test(cue.text));
  const name = String(font || fontFor(hindi, platform))
    .replace(/[,\r\n]/g, " ")
    .trim();
  const upright = height > width;
  const px = Math.round((upright ? width * 1.35 : height) * (SIZES[size] || SIZES.medium));
  const margin = Math.round(height * (upright ? 0.16 : 0.06));
  const side = Math.round(width * 0.06);
  const max = Math.max(12, Math.floor((width - 2 * side) / (px * 0.52)));
  const lines = cues.map((cue) => {
    const text = wrap(plain(cue.text), max).join("\\N");
    return `Dialogue: 0,${stamp(cue.start)},${stamp(cue.end)},Caption,,0,0,0,,${text}`;
  });
  const body = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,${name},${px},${look.colour},${look.colour},${look.outline},${look.back},${look.bold},0,0,0,100,100,0,0,${look.border},${(px * look.edge).toFixed(1)},${(px * look.shadow).toFixed(1)},${ALIGN[position] || 2},${side},${side},${margin},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join("\n")}
`;
  return { body, font: name, hindi };
}

module.exports = { toAss, wrap, plain, STYLES, HINDI };
