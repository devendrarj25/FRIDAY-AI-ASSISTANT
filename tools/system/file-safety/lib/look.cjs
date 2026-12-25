// FRIDAY · tools/system/file-safety · lib/look
//
// What a file says about itself, read without running it: its real type from its first bytes, tricks in its name,
// Windows' "downloaded from" mark, its signature and the words Microsoft Defender uses. Pure functions on text and
// bytes, so all of it is tested on any system.
"use strict";

const path = require("node:path");

const list = (text) => new Set(text.split(" "));
/** Endings Windows runs as code when the file is opened. */
const RUNS = list(
  "exe msi msix msixbundle appx appxbundle bat cmd com scr pif ps1 psm1 vbs vbe js jse wsf wsh hta jar reg lnk cpl dll sys msc msp gadget appref-ms application chm inf scf settingcontent-ms xll vb pyw ws wsc sct ps1xml vsto diagcab appinstaller",
);
/** Endings that can carry code inside, and what to know about each. */
const CARRIES = {
  docm: "It can hold macros. Do not press Enable Content unless you trust the sender.",
  xlsm: "It can hold macros. Do not press Enable Content unless you trust the sender.",
  xlam: "It is an Excel add-in, which is code.",
  pptm: "It can hold macros. Do not press Enable Content unless you trust the sender.",
  dotm: "It can hold macros. Do not press Enable Content unless you trust the sender.",
  doc: "This old format can hold macros.",
  xls: "This old format can hold macros.",
  one: "A OneNote file can hide a program behind a picture.",
  iso: "It opens like a drive and can hold programs that skip the download warning.",
  img: "It opens like a drive and can hold programs that skip the download warning.",
  vhd: "It opens like a drive and can hold programs.",
  vhdx: "It opens like a drive and can hold programs.",
  zip: "Look at what is inside before opening anything from it.",
  rar: "Look at what is inside before opening anything from it.",
  "7z": "Look at what is inside before opening anything from it.",
  html: "A saved web page can show a fake sign-in form.",
  htm: "A saved web page can show a fake sign-in form.",
  svg: "An SVG picture can carry a script.",
  url: "It opens a web address.",
  py: "It is a Python script.",
  sh: "It is a shell script.",
  rdp: "It connects this PC to another computer and can share your drives and clipboard with it.",
  iqy: "It makes Excel fetch data from the web, which can start a program.",
  slk: "It opens in Excel and can hold macros.",
};
const LOOKS_HARMLESS = list(
  "pdf doc docx xls xlsx ppt pptx txt rtf csv jpg jpeg png gif webp bmp mp3 mp4 mkv avi mov wav zip html",
);

const bytes = (...values) => Buffer.from(values);
const ascii = (text) => Buffer.from(text, "latin1");
/** `[type, first bytes, endings that fit, offset]`; the first match wins. */
const TYPES = [
  [
    "Windows program",
    ascii("MZ"),
    "exe dll scr com sys cpl ocx msstyles mui efi pyd node ax drv acm xll",
  ],
  ["Linux program", bytes(0x7f, 0x45, 0x4c, 0x46), "so elf bin o"],
  ["Windows shortcut", bytes(0x4c, 0, 0, 0, 1, 0x14, 2, 0), "lnk"],
  ["PDF document", ascii("%PDF-"), "pdf ai"],
  [
    "ZIP package",
    bytes(0x50, 0x4b, 3, 4),
    "zip docx xlsx pptx docm xlsm pptm dotx dotm xltx potx xlam odt ods odp epub jar apk aab msix msixbundle appx appxbundle vsix nupkg whl xpi crx kmz 3mf cbz ipa war usdz pages numbers key",
  ],
  [
    "old Office file or Windows installer",
    bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1),
    "doc xls ppt msi msp msg mst vsd pub db dot xlt",
  ],
  ["RAR archive", ascii("Rar!"), "rar cbr"],
  ["7-Zip archive", bytes(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c), "7z"],
  ["GZIP archive", bytes(0x1f, 0x8b), "gz tgz svgz"],
  ["cabinet archive", ascii("MSCF"), "cab msu"],
  ["PNG picture", bytes(0x89, 0x50, 0x4e, 0x47), "png apng"],
  ["JPEG picture", bytes(0xff, 0xd8, 0xff), "jpg jpeg jfif jpe"],
  ["GIF picture", ascii("GIF8"), "gif"],
  ["RIFF media", ascii("RIFF"), "wav avi webp ani"],
  ["MP4 or MOV video", ascii("ftyp"), "mp4 m4a m4v mov 3gp heic heif avif m4b", 4],
  ["Matroska video", bytes(0x1a, 0x45, 0xdf, 0xa3), "mkv webm mka"],
  ["MP3 audio", ascii("ID3"), "mp3"],
  ["rich text", ascii("{\\rtf"), "rtf doc"],
  ["SQLite database", ascii("SQLite format 3"), "db sqlite sqlite3"],
];

/** The real type of the first bytes: `{ type, program, fits }`; `fits` is null when there is no known type. */
function sniff(head, ext) {
  for (const [type, magic, endings, offset = 0] of TYPES) {
    if (head.length < offset + magic.length) continue;
    if (!head.subarray(offset, offset + magic.length).equals(magic)) continue;
    return { type, program: / program$/.test(type), fits: list(endings).has(ext) };
  }
  const start = head
    .subarray(0, 512)
    .toString("latin1")
    .replace(/^\u00ef\u00bb\u00bf/, "")
    .trimStart();
  if (/^<(?:!doctype html|html|script)/i.test(start))
    return {
      type: "web page",
      program: false,
      fits: list("html htm xhtml hta mht php asp aspx").has(ext),
    };
  if (/^#!/.test(start))
    return {
      type: "script",
      program: true,
      fits: list("sh py rb pl bash zsh js mjs cjs ps1 ts").has(ext) || !ext,
    };
  const binary = head.subarray(0, 4096).includes(0);
  return {
    type: head.length ? (binary ? "unknown data" : "text") : "empty file",
    program: false,
    fits: null,
  };
}

/** Tricks in the name itself. */
function nameTricks(name) {
  const tricks = [];
  if (/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(name))
    tricks.push(
      "The name holds hidden characters that show its ending backwards, a common disguise.",
    );
  const plain = name.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
  const parts = plain.toLowerCase().split(".");
  const ext = parts.length > 1 ? parts[parts.length - 1].trim() : "";
  const inner = parts.length > 2 ? parts[parts.length - 2].trim() : "";
  if (RUNS.has(ext) && LOOKS_HARMLESS.has(inner))
    tricks.push(`It looks like a .${inner} file but really ends in .${ext}, which Windows runs.`);
  if (/\s{5,}\.[^.]+$/.test(plain)) tricks.push("Many spaces push its real ending out of sight.");
  return { ext, tricks };
}

const ZONES = {
  0: "this PC",
  1: "the local network",
  2: "a trusted site",
  3: "the internet",
  4: "a restricted site",
};

/** A web address without the parts that may hold a key: no user, query or fragment. */
function shownUrl(raw) {
  try {
    const url = new URL(String(raw));
    if (!/^https?:$/.test(url.protocol)) return null;
    return `${url.protocol}//${url.host}${url.pathname}`.slice(0, 300);
  } catch {
    return null;
  }
}

/** The Zone.Identifier stream Windows keeps on a downloaded file. */
function readMark(text) {
  const values = {};
  for (const line of String(text || "")
    .replace(/\u0000/g, "")
    .split(/\r?\n/)) {
    const match = line.match(/^\s*(ZoneId|HostUrl|ReferrerUrl)\s*=\s*(.*?)\s*$/i);
    if (match) values[match[1].toLowerCase()] = match[2];
  }
  const zone = Number(values.zoneid);
  if (!Number.isInteger(zone) || !(zone in ZONES)) return null;
  return {
    zone,
    from: ZONES[zone],
    downloadedFrom: shownUrl(values.hosturl),
    page: shownUrl(values.referrerurl),
    blocked: zone >= 3,
  };
}

/** The common name in a certificate subject (`CN="Contoso, Inc.", O=...`). */
function commonName(subject) {
  const match = String(subject || "").match(/(?:^|,\s*)CN=(?:"((?:[^"]|"")*)"|([^,]*))/i);
  return match ? (match[1] != null ? match[1].replace(/""/g, '"') : match[2]).trim() || null : null;
}

const SIGNATURES = {
  Valid: ["valid", "The signature is valid."],
  NotSigned: ["unsigned", "It has no digital signature, so Windows cannot tell who made it."],
  HashMismatch: ["broken", "It was changed after its maker signed it. Do not open it."],
  NotTrusted: ["untrusted", "It is signed, but Windows does not trust the signer."],
  NotSupportedFileFormat: ["not signable", "This kind of file carries no signature."],
  Incompatible: ["not signable", "This signature cannot be checked on this PC."],
};

function readSignature(out) {
  const [state, meaning] = SIGNATURES[out.status] || [
    out.subject ? "untrusted" : "not signable",
    out.subject
      ? "It is signed, but Windows could not confirm the signature."
      : "This kind of file carries no signature.",
  ];
  return {
    state,
    signer: commonName(out.subject),
    issuer: commonName(out.issuer),
    timestamped: Boolean(out.stamped),
    certificateUntil: out.validUntil || null,
    partOfWindows: Boolean(out.windows),
    meaning:
      state === "valid" && out.subject
        ? `Signed by ${commonName(out.subject)}, and unchanged since.`
        : meaning,
    ...(state === "untrusted" && out.message
      ? { windowsSaid: String(out.message).slice(0, 300) }
      : {}),
  };
}

/** The verdict of an inspection: danger, careful or no warning signs, always with the reasons. */
function verdict({ ext, tricks, real, signature, mark }) {
  const danger = [...tricks];
  const careful = [];
  const ending = RUNS.has(ext);
  const runs = ending || (real.program && real.fits !== false && !Object.hasOwn(CARRIES, ext));
  const does = ending ? "It runs code when opened" : `It is a ${real.type}`;
  if (real.program && !ending && real.fits === false)
    danger.push(`Its content is a ${real.type}, but its ending .${ext || "(none)"} hides that.`);
  else if (real.fits === false && real.type !== "text")
    careful.push(
      `Its content is a ${real.type}, which does not fit the ending .${ext || "(none)"}.`,
    );
  if (signature && signature.state === "broken") danger.push(signature.meaning);
  if (runs) {
    if (!signature) careful.push(`${does}, and its signature was not checked.`);
    else if (signature.state === "unsigned" || signature.state === "not signable")
      careful.push(`${does}, and nobody signed it.`);
    else if (signature.state === "untrusted") careful.push(signature.meaning);
  } else if (Object.hasOwn(CARRIES, ext)) careful.push(CARRIES[ext]);
  if (mark && mark.zone === 4) danger.push("Windows marks it as coming from a restricted site.");
  const level = danger.length ? "danger" : careful.length ? "careful" : "no warning signs";
  const summary =
    level === "danger"
      ? "Do not open this file."
      : level === "careful"
        ? "Open it only if you know who sent it and expected it."
        : "Nothing suspicious was found from the outside.";
  return {
    level,
    summary,
    reasons: [...danger, ...careful],
    note: "This looks at the file from the outside; it is no guarantee. scan_path asks Microsoft Defender to scan it.",
  };
}

const THREAT_STATUS = {
  1: "found, not dealt with yet",
  2: "cleaned",
  3: "in quarantine",
  4: "removed",
  5: "allowed by you",
  6: "blocked",
  102: "quarantine failed",
  103: "removal failed",
  104: "allowing failed",
  105: "left as it was",
  107: "blocking failed",
};
const SEVERITY = { 1: "low", 2: "moderate", 4: "high", 5: "severe" };

function readThreats(rows) {
  return [rows]
    .flat()
    .filter(Boolean)
    .map((row) => ({
      name: row.name || `threat ${row.threatId}`,
      severity: SEVERITY[row.severity] || row.severityName || null,
      status:
        THREAT_STATUS[row.status] ||
        (row.acted === true ? "dealt with" : row.acted === false ? "found" : "unknown"),
      open: [1, 102, 103, 105, 107].includes(row.status),
      time: row.time || null,
      where: [row.resources]
        .flat()
        .filter(Boolean)
        .map((item) =>
          String(item)
            .replace(/^(file|containerfile):_?/i, "")
            .slice(0, 300),
        ),
    }));
}

const DEFENDER_ERRORS = {
  "0x800106ba":
    "Microsoft Defender's service is off, usually because another antivirus protects this PC.",
  "0x80508023": "Windows removed or moved that file before the scan.",
  "0x80070005": "Windows did not allow the scan.",
  "0x800704ec": "Microsoft Defender is switched off by a policy or another antivirus.",
};

/** MpCmdRun's answer. Its exit code 2 means "found" and also "failed", so the words decide between them. */
function readScan({ code, text }) {
  const body = String(text || "");
  const threats = [...body.matchAll(/^\s*Threat\s*:\s*(.+?)\s*$/gm)].map((match) => match[1]);
  const files = [...body.matchAll(/^\s*(?:file|containerfile)\s*:\s*(.+?)\s*$/gm)].map(
    (match) => match[1],
  );
  // On a Windows in another language the labels are translated; a threat's own name ("Virus:DOS/EICAR_Test_File") is not.
  if (!threats.length && Number(code) === 2) {
    const named = /:\s*([A-Z][A-Za-z]+:[A-Za-z0-9]+\/\S+)\s*$/gm;
    threats.push(...[...body.matchAll(named)].map((match) => match[1]));
    if (threats.length)
      files.push(...[...body.matchAll(/:\s*([A-Za-z]:\\.+?)\s*$/gm)].map((match) => match[1]));
  }
  if (threats.length)
    return {
      state: "threats",
      threats: [...new Set(threats)],
      files: [...new Set(files)].slice(0, 50),
    };
  const count = body.match(/found\s+(\d+)\s+threats?/i);
  if (count && Number(count[1]) > 0)
    return { state: "threats", threats: [`${count[1]} unnamed`], files: [] };
  if (/was skipped/i.test(body)) return { state: "failed", why: "Microsoft Defender skipped it." };
  if (Number(code) === 0) return { state: "clean" };
  const id = (body.match(/0x[0-9a-f]{8}/i) || [""])[0].toLowerCase();
  return {
    state: "failed",
    why:
      DEFENDER_ERRORS[id] ||
      `Microsoft Defender did not finish the scan${id ? ` (${id})` : ` (exit ${code})`}. If another antivirus protects this PC, scan with that one.`,
  };
}

const days = (iso, now) => {
  const at = Date.parse(String(iso || ""));
  return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 86_400_000)) : null;
};

/** Defender's state in plain words; another antivirus is named, never judged. */
function readStatus({ defender, products, why }, now) {
  const others = [products]
    .flat()
    .filter((row) => row && row.name && !/defender/i.test(row.name))
    // productState: the second byte is 0x10 while the product is on.
    .map((row) => ({ name: row.name, on: ((Number(row.state) >> 12) & 0xf) === 1 }));
  const other = others.find((row) => row.on);
  if (!defender)
    return {
      ok: Boolean(others.length),
      defender: null,
      otherAntivirus: others,
      protected: Boolean(other),
      warnings: other
        ? []
        : ["Microsoft Defender did not answer, and no other antivirus reports that it is on."],
      ...(others.length
        ? {}
        : {
            error: `Microsoft Defender did not answer. ${String(why || "").slice(0, 300)}`.trim(),
          }),
      meaning: other
        ? `${other.name} protects this PC; Microsoft Defender stands aside.`
        : "FRIDAY cannot confirm that an antivirus is on.",
    };
  const definitionDays = days(defender.definitionsAt, now);
  const quickDays = days(defender.quickScanAt, now);
  const passive = /passive|sxs/i.test(String(defender.mode));
  const warnings = [];
  if (!passive && !other) {
    if (!defender.realTime)
      warnings.push("Real-time protection is off. Turn it on in Windows Security.");
    if (definitionDays != null && definitionDays > 7)
      warnings.push(`The virus definitions are ${definitionDays} days old. Update them.`);
    if (quickDays == null || quickDays > 30)
      warnings.push("There was no quick scan in the last 30 days.");
  }
  const on = Boolean(other) || (Boolean(defender.antivirus) && Boolean(defender.realTime));
  return {
    ok: true,
    protected: on,
    defender: {
      mode: defender.mode || null,
      realTime: Boolean(defender.realTime),
      tamperProtection: Boolean(defender.tamper),
      definitions: defender.definitions || null,
      definitionDays,
      lastQuickScan: defender.quickScanAt || null,
      quickScanDays: quickDays,
      lastFullScan: defender.fullScanAt || null,
    },
    otherAntivirus: others,
    warnings,
    meaning: other
      ? `${other.name} protects this PC; Microsoft Defender stands aside.`
      : on
        ? `Microsoft Defender is on${definitionDays == null ? "" : `, with definitions from ${definitionDays === 0 ? "today" : `${definitionDays} day${definitionDays === 1 ? "" : "s"} ago`}`}.`
        : "Microsoft Defender is not protecting this PC right now.",
  };
}

const extOf = (file) => path.extname(file).slice(1).toLowerCase();

module.exports = {
  RUNS,
  extOf,
  sniff,
  nameTricks,
  readMark,
  readSignature,
  commonName,
  verdict,
  readThreats,
  readScan,
  readStatus,
};
