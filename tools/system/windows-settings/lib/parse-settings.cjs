// FRIDAY · tools/system/windows-settings · lib/parse-settings
//
// Pure parsers for the text Windows prints (netsh, powercfg, the battery report XML) and the fixed ms-settings
// map. No OS access here, so the tests run them on captured fixture text on any machine. MAC addresses (the
// adapter's and each access point's BSSID) and Wi-Fi keys are never returned.

/** The only Settings pages FRIDAY opens: a fixed map, never a free-form URI. */
const SETTINGS_PAGES = Object.freeze({
  display: "ms-settings:display",
  sound: "ms-settings:sound",
  bluetooth: "ms-settings:bluetooth",
  wifi: "ms-settings:network-wifi",
  nightlight: "ms-settings:nightlight",
  power: "ms-settings:powersleep",
  storage: "ms-settings:storagesense",
  apps: "ms-settings:appsfeatures",
  updates: "ms-settings:windowsupdate",
  privacy: "ms-settings:privacy",
  location: "ms-settings:privacy-location",
});

/** `Key : value` lines (netsh pads the key with spaces); keys lower-cased with single spaces. */
function keyValues(block) {
  const out = [];
  for (const raw of String(block || "").split(/\r?\n/)) {
    const hit = /^\s*([^:]+?)\s+:\s?(.*)$/.exec(raw);
    if (!hit) continue;
    out.push([hit[1].trim().toLowerCase().replace(/\s+/g, " "), hit[2].trim(), raw]);
  }
  return out;
}

const percent = (value) => {
  const hit = /(\d+)\s*%/.exec(String(value || ""));
  return hit ? Number(hit[1]) : null;
};
const numberOr = (value) => {
  const n = Number(String(value || "").replace(/[^\d.]/g, ""));
  return String(value || "").trim() && Number.isFinite(n) ? n : null;
};

const ADAPTER_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The same on a PC whose Windows speaks another language, where netsh translates every label but SSID: the adapter is
 * the block around its GUID (name two lines above, description one above), and values are known by their shape.
 */
function interfacesByShape(text) {
  const rows = keyValues(text);
  const starts = rows.flatMap(([, value], i) => (i >= 2 && ADAPTER_GUID.test(value) ? [i] : []));
  return starts.map((at, n) => {
    const block = rows.slice(at + 1, n + 1 < starts.length ? starts[n + 1] - 2 : rows.length);
    const ssid = block.find(([key]) => key === "ssid");
    const signal = block.map(([, value]) => value).find((value) => /^\d{1,3}\s*%$/.test(value));
    const band = block
      .map(([, value]) => value)
      .find((value) => /^\d(?:[.,]\d)?\s*GHz$/i.test(value));
    const radio = block.map(([, value]) => value).find((value) => /^802\.11/i.test(value));
    return {
      name: rows[at - 2][1],
      description: rows[at - 1][1],
      state: ssid ? "connected" : "not connected",
      ...(ssid ? { ssid: ssid[1] } : {}),
      ...(band ? { band } : {}),
      ...(radio ? { radio } : {}),
      ...(signal ? { signal: percent(signal) } : {}),
    };
  });
}

/** What netsh said when nothing could be read from it, as one short sentence. */
function wlanSaid(text) {
  return String(text || "")
    .replace(/[-=]{4,}/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/** `netsh wlan show interfaces`: one record per interface; no MAC, no BSSID, no key. */
function parseWlanInterfaces(text) {
  const read = interfacesByLabel(text);
  return read.length ? read : interfacesByShape(text);
}

function interfacesByLabel(text) {
  const interfaces = [];
  let current = null;
  for (const [key, value] of keyValues(text)) {
    if (key === "name") {
      current = { name: value };
      interfaces.push(current);
      continue;
    }
    if (!current) continue;
    if (key === "description") current.description = value;
    else if (key === "state") current.state = value;
    else if (key === "ssid") current.ssid = value;
    else if (key === "band") current.band = value;
    else if (key === "channel") current.channel = numberOr(value);
    else if (key === "radio type") current.radio = value;
    else if (key === "authentication") current.authentication = value;
    else if (key === "cipher") current.cipher = value;
    else if (key === "signal") current.signal = percent(value);
    else if (key === "receive rate (mbps)") current.receiveMbps = numberOr(value);
    else if (key === "transmit rate (mbps)") current.transmitMbps = numberOr(value);
    else if (key === "profile") current.profile = value;
  }
  return interfaces;
}

/** `netsh wlan show networks mode=bssid`: networks in range, strongest first; BSSIDs are counted, not shown. */
function parseWlanNetworks(text) {
  const networks = [];
  let current = null;
  for (const [key, value] of keyValues(text)) {
    if (/^ssid \d+$/.test(key)) {
      current = {
        ssid: value || "(hidden network)",
        hidden: !value,
        authentication: null,
        encryption: null,
        accessPoints: 0,
        signal: null,
        bands: [],
        channels: [],
      };
      networks.push(current);
      continue;
    }
    if (!current) continue;
    if (key === "authentication") current.authentication = value;
    else if (key === "encryption") current.encryption = value;
    else if (/^bssid \d+$/.test(key)) current.accessPoints += 1;
    // SSID and BSSID are not translated, and only the signal is a bare percentage, so this holds in any language.
    else if (key === "signal" || (current.accessPoints && /^\d{1,3}\s*%$/.test(value))) {
      const s = percent(value);
      if (s != null && (current.signal == null || s > current.signal)) current.signal = s;
    } else if (key === "band" && value && !current.bands.includes(value)) current.bands.push(value);
    else if (key === "channel") {
      const c = numberOr(value);
      if (c != null && !current.channels.includes(c)) current.channels.push(c);
    }
  }
  return networks.sort((a, b) => (b.signal ?? -1) - (a.signal ?? -1));
}

/**
 * Windows 11 24H2 and later answer netsh's WLAN commands only when location access is on; otherwise netsh prints a
 * notice instead of the networks. True for that notice, so FRIDAY says what to turn on instead of "no networks".
 */
function wlanNeedsLocation(text) {
  return /location permission|location services/i.test(String(text || ""));
}

const GUID =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+\((.*?)\)\s*(\*)?\s*$/i;

/** `powercfg /list`: every plan with its GUID, name and whether it is active (the line ends in `*`). */
function parsePowerPlans(text) {
  const plans = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const hit = GUID.exec(line);
    if (hit)
      plans.push({ guid: hit[1].toLowerCase(), name: hit[2].trim(), active: Boolean(hit[3]) });
  }
  return plans;
}

/** One plan by GUID or by name (case-insensitive, exact first, then a unique prefix). */
function findPlan(plans, wanted) {
  const w = String(wanted || "")
    .trim()
    .toLowerCase();
  if (!w) return null;
  return (
    plans.find((plan) => plan.guid === w) ||
    plans.find((plan) => plan.name.toLowerCase() === w) ||
    (() => {
      const hits = plans.filter((plan) => plan.name.toLowerCase().startsWith(w));
      return hits.length === 1 ? hits[0] : null;
    })()
  );
}

const tag = (xml, name) => {
  const hit = new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`, "i").exec(xml);
  return hit ? hit[1] : null;
};

/** The battery report XML: design and full-charge capacity (mWh) and cycle count only; nothing identifying. */
function parseBatteryReport(xml) {
  const text = String(xml || "");
  const first = /<Battery>([\s\S]*?)<\/Battery>/i.exec(text);
  if (!first) return null;
  const design = numberOr(tag(first[1], "DesignCapacity"));
  const full = numberOr(tag(first[1], "FullChargeCapacity"));
  const cycles = numberOr(tag(first[1], "CycleCount"));
  return {
    designCapacityMWh: design,
    fullChargeCapacityMWh: full,
    cycleCount: cycles,
    healthPercent: design && full ? Math.round((full / design) * 100) : null,
  };
}

/** Win32_Battery BatteryStatus codes, in words. */
const BATTERY_STATUS = Object.freeze({
  1: "discharging",
  2: "on AC power",
  3: "fully charged",
  4: "low",
  5: "critical",
  6: "charging",
  7: "charging (high)",
  8: "charging (low)",
  9: "charging (critical)",
  10: "undefined",
  11: "partially charged",
});

/** The registry's 0/1 light flags as words, for the theme read and its undo value. */
function themeMode(flags) {
  const word = (value) => (value === 1 ? "light" : value === 0 ? "dark" : null);
  return { apps: word(flags && flags.appsLight), system: word(flags && flags.systemLight) };
}

module.exports = {
  SETTINGS_PAGES,
  BATTERY_STATUS,
  parseWlanInterfaces,
  parseWlanNetworks,
  wlanSaid,
  wlanNeedsLocation,
  parsePowerPlans,
  findPlan,
  parseBatteryReport,
  themeMode,
};
