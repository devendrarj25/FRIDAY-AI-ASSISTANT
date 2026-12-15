/**
 * Windows speech through the system voice. This builds the command.
 * It does not launch a process. A non-Windows host reports the voice absent.
 * A wave path makes the synthesizer write a file instead of speaking, so the
 * page can play that file once and the capture graph can cancel the echo.
 *
 * One FRIDAY voice on this engine too (see voice-ssml.cjs):
 *   - the pace and the pitch offset of her identity reach the system voice as SSML prosody (`SpeakSsml`), and a
 *     delivery cue ([pause:300], [soft]) becomes a break or a prosody change, never a spoken word. Plain text with
 *     no pitch and no cue keeps the plain `Speak` call it always had;
 *   - a reply longer than 400 characters is spoken in chunks cut at sentence ends (it used to be cut off at 400);
 *   - a line written in Devanagari is refused when no Hindi voice is installed (it would be read letter by letter,
 *     or not at all): the script says `VOICE no-hindi` and, when asked, speaks one short English note instead;
 *   - SSML that the system voice rejects falls back to the plain text of the same chunk.
 * Nothing here has been run on Windows: the script is only parsed and its text checked in tests (unverified).
 */
const {
  buildVoiceContent,
  hasDeliveryCue,
  plainWithPauses,
  ratePercent,
} = require("./voice-ssml.cjs");

const NO_INDIAN_VOICE =
  "No Indian voice is installed. Windows Settings, Time and language, Speech, Add voices, Hindi (India).";

/** What the system voice says, in English, when it is asked for Hindi and has no Hindi voice. */
const NO_HINDI_SPOKEN_NOTE =
  "I cannot read Hindi aloud because no Hindi voice is installed. Add one in Windows Settings, then ask again.";

/** One chunk of text at most this many characters (the system voice call has always been capped here). */
const CHUNK_CHARS = 400;
/** At most this many chunks are spoken for one line (a reply is made of clauses far shorter than this). */
const MAX_CHUNKS = 10;

// PowerShell ends a single-quoted string on any of these, not only the ASCII one
// (about_Quoting_Rules). Each becomes an ASCII quote, then every quote is doubled.
const PS_SINGLE_QUOTES = /['\u2018\u2019\u201A\u201B]/g;
// C0 and C1 controls, DEL, and the Unicode line and paragraph separators.
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;
// A surrogate half with no partner cannot be passed on a Windows command line intact.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** One PowerShell single-quoted literal body: `$`, backticks and `$(...)` stay text. */
function psLiteral(value, maxChars) {
  let clean = String(value || "")
    .replace(LONE_SURROGATE, "")
    .replace(CONTROL_CHARS, " ");
  if (maxChars) clean = Array.from(clean).slice(0, maxChars).join("");
  return clean.replace(PS_SINGLE_QUOTES, "'").replace(/'/g, "''");
}

/** True when most of the letters of the text are Devanagari: the line needs a Hindi voice. */
function needsHindiVoice(text) {
  const value = String(text || "");
  const devanagari = (value.match(/[\u0900-\u097F]/g) || []).length;
  const latin = (value.match(/[A-Za-z]/g) || []).length;
  return devanagari > 0 && devanagari >= latin;
}

/**
 * The text as chunks of at most `max` characters (code points), cut at the end of a sentence where there is one,
 * else at a comma or a space, else anywhere (never inside a surrogate pair). Blank pieces are dropped, at most
 * `MAX_CHUNKS` are kept. A delivery tag is never split in two.
 */
function chunkText(text, max = CHUNK_CHARS) {
  const clean = String(text || "")
    .replace(LONE_SURROGATE, "")
    .replace(CONTROL_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(clean);
  const chunks = [];
  let at = 0;
  while (at < chars.length && chunks.length < MAX_CHUNKS) {
    if (chars.length - at <= max) {
      chunks.push(chars.slice(at).join(""));
      break;
    }
    const window = chars.slice(at, at + max);
    let cut = -1;
    for (const mark of [/[.!?\u0964\u0965]/, /[,;:]/, /\s/]) {
      for (let i = window.length - 1; i > max * 0.3; i -= 1) {
        if (mark.test(window[i] || "")) {
          cut = i + 1;
          break;
        }
      }
      if (cut > 0) break;
    }
    // Do not leave the open half of a delivery tag at the end of a chunk.
    let end = cut > 0 ? cut : max;
    const open = window.slice(0, end).join("").lastIndexOf("[");
    const close = window.slice(0, end).join("").lastIndexOf("]");
    if (open > close && open > 0)
      end = Array.from(window.slice(0, end).join("").slice(0, open)).length;
    chunks.push(
      chars
        .slice(at, at + end)
        .join("")
        .trim(),
    );
    at += end;
  }
  return chunks.filter((chunk) => chunk.length > 0);
}

/**
 * The SSML a chunk is spoken with: the voice's own name and language are filled in by the script (from the voice it
 * picked), so the voice never changes. `ratePerCent` and `pitchSt` are the identity's numbers, bounded again here.
 */
function ssmlContent(chunk, { rate, pitchSt }) {
  return buildVoiceContent(chunk, { rate, pitchSt });
}

function sapiScript(text, options = {}) {
  const wav = psLiteral(options.wav);
  const rate = Number(options.rate);
  const volume = Number(options.volume);
  const pitchSt = Number(options.pitchSt);
  const chunks = chunkText(text, CHUNK_CHARS);
  const needHindi = needsHindiVoice(text);
  const markup = (Number.isFinite(pitchSt) && Math.abs(pitchSt) >= 0.05) || hasDeliveryCue(text);
  const lines = [
    "Add-Type -AssemblyName System.Speech",
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    "$pick = $null",
    "$indian = $false",
    "$hindi = $false",
    "foreach ($v in $s.GetInstalledVoices()) { if ([string]$v.VoiceInfo.Culture -like 'hi*') { $hindi = $true } }",
    `$needHindi = $${needHindi ? "true" : "false"}`,
  ];
  if (needHindi) {
    // A line in Devanagari is spoken only by a Hindi voice, a female one first.
    lines.push(
      "if ($hindi) {",
      "  foreach ($v in $s.GetInstalledVoices()) {",
      "    $info = $v.VoiceInfo",
      "    if ([string]$info.Culture -like 'hi*' -and [string]$info.Gender -eq 'Female') { $pick = $info.Name; $indian = $true; break }",
      "  }",
      "  if (-not $pick) { foreach ($v in $s.GetInstalledVoices()) { if ([string]$v.VoiceInfo.Culture -like 'hi*') { $pick = $v.VoiceInfo.Name; $indian = $true; break } } }",
      "}",
    );
  } else {
    // An English line prefers the Indian English voice over a Hindi one, then any Indian female voice.
    lines.push(
      "foreach ($v in $s.GetInstalledVoices()) {",
      "  $info = $v.VoiceInfo",
      "  if ([string]$info.Gender -eq 'Female' -and [string]$info.Culture -like 'en-IN*') { $pick = $info.Name; $indian = $true; break }",
      "}",
    );
  }
  lines.push(
    "if (-not $pick) {",
    "  foreach ($v in $s.GetInstalledVoices()) {",
    "    $info = $v.VoiceInfo",
    "    $n = $info.Name",
    "    $g = [string]$info.Gender",
    "    if ($g -eq 'Female' -and $n -match 'Swara|Heera|Kalpana|Neerja') { $pick = $n; $indian = $true; break }",
    "  }",
    "}",
    "if (-not $pick) {",
    "  foreach ($v in $s.GetInstalledVoices()) {",
    "    $info = $v.VoiceInfo",
    "    $n = $info.Name",
    "    $c = [string]$info.Culture",
    "    $g = [string]$info.Gender",
    "    if ($g -eq 'Female' -and ($c -like 'hi*' -or $c -like 'en-IN*')) { $pick = $n; $indian = $true; break }",
    "  }",
    "}",
    "if (-not $pick) {",
    "  foreach ($v in $s.GetInstalledVoices()) {",
    "    $info = $v.VoiceInfo",
    "    if ([string]$info.Gender -eq 'Female') { $pick = $info.Name; break }",
    "  }",
    "}",
    "if ($pick) { try { $s.SelectVoice($pick) } catch { $pick = $null; $indian = $false } }",
    "if ($indian -and $pick) { Write-Output ('VOICE ' + $pick) } elseif ($pick) { Write-Output ('VOICE other ' + $pick) } else { Write-Output 'VOICE none-indian' }",
  );
  // The Hindi guard: no Hindi voice, so the Devanagari line is not spoken (an English note is, when asked for).
  const note = options.noteIfNoHindi === true ? psLiteral(NO_HINDI_SPOKEN_NOTE) : "";
  lines.push(
    "if ($needHindi -and -not $hindi) {",
    "  Write-Output 'VOICE no-hindi'",
    ...(note
      ? [...(wav ? [`  $s.SetOutputToWaveFile('${wav}')`] : []), `  $s.Speak('${note}')`]
      : []),
    "  $s.Dispose()",
    "  exit",
    "}",
  );
  if (markup) {
    lines.push(
      "$lang = 'en-US'",
      "foreach ($v in $s.GetInstalledVoices()) { if ($v.VoiceInfo.Name -eq $pick) { $lang = [string]$v.VoiceInfo.Culture.Name } }",
      "$vname = [System.Security.SecurityElement]::Escape([string]$pick)",
    );
  }
  if (!markup && Number.isFinite(rate)) {
    const sapiRate = Math.max(-10, Math.min(10, Math.round((rate - 1) * 10)));
    lines.push(`$s.Rate = ${sapiRate}`);
  }
  if (Number.isFinite(volume)) {
    const vol = Math.max(0, Math.min(100, Math.round(volume * 100)));
    lines.push(`$s.Volume = ${vol}`);
  }
  if (wav) lines.push(`$s.SetOutputToWaveFile('${wav}')`);
  for (const chunk of chunks) {
    if (!markup) {
      lines.push(`$s.Speak('${psLiteral(chunk, CHUNK_CHARS)}')`);
      continue;
    }
    const inner = psLiteral(
      ssmlContent(chunk, {
        rate: Number.isFinite(rate) ? rate : 1,
        pitchSt: Number.isFinite(pitchSt) ? pitchSt : 0,
      }),
    );
    // SSML first; a system voice that rejects it speaks the same words as plain text.
    lines.push(
      `try { $s.SpeakSsml('<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="' + $lang + '"><voice name="' + $vname + '">${inner}</voice></speak>') } catch { $s.Speak('${psLiteral(plainWithPauses(chunk), CHUNK_CHARS)}') }`,
    );
  }
  lines.push("$s.Dispose()");
  return lines.join("; ");
}

function sapiCommand(text, options) {
  return [
    "powershell",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    sapiScript(text, options || {}),
  ];
}

function sapiAvailable(platform = process.platform) {
  return platform === "win32";
}

module.exports = {
  sapiCommand,
  sapiAvailable,
  sapiScript,
  chunkText,
  needsHindiVoice,
  ratePercent,
  NO_INDIAN_VOICE,
  NO_HINDI_SPOKEN_NOTE,
};
