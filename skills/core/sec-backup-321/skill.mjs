// FRIDAY · skill: sec-backup-321 · holds the places of a backup against the 3-2-1 rule: three copies, two kinds of
// storage, one away from home, and one nobody can overwrite.
const PLACES = [
  {
    kind: "cloud",
    away: true,
    re: /(?:google ?drive|gdrive|one ?drive|dropbox|i ?cloud|google photos|cloud|backblaze|\bs3\b|mega\b|क्लाउड)/i,
  },
  {
    kind: "usb disk",
    away: false,
    re: /(?:external (?:drive|disk|hdd|ssd|hard ?(?:drive|disk))|portable (?:drive|disk|ssd)|usb(?: ?(?:drive|disk|stick))?|pen ?drive|hard ?disk|hdd|पेन ?ड्राइव|हार्ड ?डिस्क)/i,
  },
  {
    kind: "network box",
    away: false,
    re: /\b(?:nas|synology|qnap|home server|second (?:pc|laptop|computer)|other (?:pc|laptop))\b/i,
  },
  { kind: "paper or disc", away: false, re: /\b(?:dvd|blu-?ray|print(?:ed|out)?|paper)\b/i },
  {
    kind: "pc",
    away: false,
    re: /(?:\b(?:laptop|pc|computer|desktop|c:|d:)(?![\p{L}])|कंप्यूटर|लैपटॉप)/iu,
  },
  { kind: "phone", away: false, re: /(?:\b(?:phone|mobile)\b|फ़?ोन)/i },
];
const AWAY =
  /\b(?:office|parents?|brother|sister|friend|locker|bank|other house|village|gaon|bhai|dost|daftar)\b|ऑफ़?िस|लॉकर|गाँव|गांव/i;
const OFFLINE = /\b(?:unplugged|disconnected|offline|locker|drawer|only (?:plugged|connected))\b/i;

export async function run(input = {}) {
  const said = String(input.prompt ?? "");
  const text = Array.isArray(input.places) ? input.places.join("\n") : String(input.text ?? said);
  const parts = text
    .split(/\r?\n|,|;|\+|\band\b|\baur\b|और/i)
    .map((part) => part.trim())
    .filter(Boolean);
  const copies = parts.flatMap((part) => {
    const place = PLACES.find((one) => one.re.test(part));
    return place
      ? [
          {
            place: part
              .replace(/^.*?(?:\b(?:are|is)|:)\s+(?=\S)/i, "")
              .replace(/^(?:(?:only|just|on|in|my|the|mere|meri)\s+)+/i, "")
              .slice(0, 80),
            kind: place.kind,
            away: place.away || AWAY.test(part),
            offline: OFFLINE.test(part) || place.kind === "paper or disc",
          },
        ]
      : [];
  });
  if (!copies.length)
    return {
      ok: false,
      needsInput: ["text"],
      error:
        "Where are your files now? Name every place, like laptop, external disk at home, Google Drive.",
    };
  const kinds = new Set(copies.map((copy) => copy.kind));
  const away = copies.filter((copy) => copy.away);
  const offline = copies.filter((copy) => copy.offline);
  const missing = [];
  if (copies.length < 3)
    missing.push(
      `${3 - copies.length} more cop${copies.length === 2 ? "y" : "ies"}: ${kinds.has("usb disk") ? "a cloud folder" : "an external disk"} is the easiest next one`,
    );
  if (kinds.size < 2)
    missing.push("another kind of storage: two disks of the same sort fail for the same reasons");
  if (!away.length)
    missing.push(
      "one copy away from home, against fire, theft and water: cloud, or a disk at a relative's place",
    );
  const tips = [];
  if (!offline.length)
    tips.push("Keep the disk unplugged after the backup, so that ransomware cannot reach it.");
  if (copies.some((copy) => copy.kind === "cloud"))
    tips.push(
      "A folder that syncs is no full backup: what you delete is deleted there too. Turn on its version history.",
    );
  tips.push("Once in three months take one file out of the backup and open it.");
  const ok = !missing.length;
  return {
    ok: true,
    answer: `${copies.length} cop${copies.length === 1 ? "y" : "ies"} on ${kinds.size} kind${kinds.size === 1 ? "" : "s"} of storage, ${away.length} away from home: ${ok ? "the 3-2-1 rule is kept" : "the 3-2-1 rule is not kept yet"}.${missing.length ? ` Missing: ${missing.join("; ")}.` : ""} ${tips[0]}`,
    meets321: ok,
    copies,
    missing,
    tips,
  };
}

export default run;
