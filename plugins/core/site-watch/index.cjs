// FRIDAY · Site Watch
//
// Watches the owner's own websites from this PC: does it answer, how fast, how long is its certificate still valid. It
// says a site is down only after a second look and only when the internet of this PC works, and it tells when the site
// is back. One small request each time; nothing is scanned.

const EMPTY = { sites: [] };
const DAY = 86_400_000;
const KIT = "tools/network/network-doctor";
const MAX_SITES = 15;

let line = Promise.resolve();
const load = async (ctx) => ({
  ...structuredClone(EMPTY),
  ...((await ctx.friday.storage.get("state")).value || {}),
});
const inLine = (work) => {
  const turn = line.then(work);
  line = turn.catch(() => {});
  return turn;
};
/** One change of what is kept at a time, so an event and a button never overwrite each other. */
const change = (ctx, edit) =>
  inLine(async () => {
    const state = await load(ctx);
    const out = await edit(state);
    const saved = await ctx.friday.storage.set("state", state);
    return saved.ok === false ? saved : out;
  });

/** What this plugin keeps: shown to the owner, or removed for good when he says so. */
function ownData(ctx) {
  ctx.ipc.register("export_data", async () => ({
    ok: true,
    answer: `Everything ${ctx.manifest.name} keeps is in plugins/data/${ctx.manifest.id}/storage.json on this PC. Long lists are cut here, not in the file.`,
    data: await load(ctx),
  }));
  ctx.ipc.register("clear_data", async () => {
    const gone = await inLine(() => ctx.friday.storage.delete("state"));
    if (gone.ok === false) return gone;
    await ctx.friday.card(null);
    return { ok: true, answer: `${ctx.manifest.name} forgot everything it kept.` };
  });
}

/** `{ host, path }` of an address on the open internet, or an error the owner can act on. */
function readSite(text) {
  let url;
  try {
    url = new URL(
      /^https?:\/\//i.test(String(text).trim())
        ? String(text).trim()
        : `https://${String(text).trim()}`,
    );
  } catch {
    return { error: "That is not a web address." };
  }
  const host = url.hostname.toLowerCase();
  if (
    !/^(?=.{4,253}$)(?:[a-z0-9-]{1,63}\.)+[a-z][a-z0-9-]{1,62}$/.test(host) ||
    /\.(?:local|lan|internal|home|localhost)$/.test(host)
  )
    return { error: "Give a public site with its name, like example.in." };
  return { host, path: url.pathname || "/" };
}
const spell = (ms) => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 90 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
const certDays = (site, at) => (site.certUntil ? Math.floor((site.certUntil - at) / DAY) : null);

/** One look at one site. Changes the row and answers what is news: "down", "back", "cert" or nothing. */
async function lookAt(ctx, site, at) {
  const got = await ctx.friday.tool(`${KIT}#http_head`, { host: site.host, path: site.path });
  if (!got.ok && (got.dryRun || got.needsOwner || got.denied || got.busy))
    return { skipped: got.error, offline: got.dryRun };
  const status = got.ok ? got.value.status : 0;
  const up = status > 0 && status < 500;
  if (!up) {
    const net = await ctx.friday.tool(`${KIT}#snapshot`, {});
    if (net.ok && net.value.online === false) return { offline: true };
  }
  site.checkedAt = at;
  site.status = status;
  site.ms = got.ok ? got.value.ms : null;
  site.why = up
    ? ""
    : status
      ? `it answers with an error (${status})`
      : String(got.error || "it does not answer").slice(0, 160);
  const day = new Date(at).toDateString();
  const today = site.days?.at(-1)?.day === day ? site.days.at(-1) : { day, looks: 0, up: 0, ms: 0 };
  today.looks += 1;
  if (up) {
    today.up += 1;
    today.ms += site.ms || 0;
  }
  site.days = [...(site.days || []).filter((row) => row.day !== day), today].slice(-90);
  const news = [];
  if (up) {
    if (site.downAt && site.told) news.push({ kind: "back", ms: at - site.downAt });
    if (site.downAt)
      site.downs = [...(site.downs || []), { at: site.downAt, ms: at - site.downAt }].slice(-50);
    Object.assign(site, { downAt: 0, fails: 0, told: false });
  } else {
    site.fails = (site.fails || 0) + 1;
    site.downAt ||= at;
    if (site.fails >= 2 && !site.told) {
      site.told = true;
      news.push({ kind: "down" });
    }
  }
  if (up && at - (site.certAt || 0) >= DAY) {
    const cert = await ctx.friday.tool(`${KIT}#tls`, { host: site.host });
    if (cert.ok) {
      site.certAt = at;
      site.certUntil = Date.parse(cert.value.validTo) || 0;
      site.certGood = cert.value.authorized !== false;
      const left = certDays(site, at);
      const step = left === null ? null : [1, 7, 14].find((limit) => left <= limit);
      if (step && site.certStep !== step) news.push({ kind: "cert", left });
      site.certStep = step || null;
    }
  }
  return { news };
}

const describe = (site, at) => {
  if (!site.checkedAt) return `${site.host}: not looked at yet`;
  const left = certDays(site, at);
  const state = site.fails
    ? `DOWN${site.downAt ? ` since ${spell(at - site.downAt)}` : ""}, ${site.why}`
    : `up${site.status >= 400 ? `, but this page answers ${site.status}` : ""}${site.ms ? `, ${site.ms} ms` : ""}`;
  return `${site.host}: ${state}${left !== null && left <= 30 ? `, certificate ends in ${left} days` : ""}${site.certGood === false ? ", the certificate is not trusted" : ""}`;
};
const uptime = (site, days, at) => {
  const rows = (site.days || []).filter((row) => at - Date.parse(row.day) < days * DAY);
  const looks = rows.reduce((sum, row) => sum + row.looks, 0);
  const up = rows.reduce((sum, row) => sum + row.up, 0);
  return {
    looks,
    percent: looks ? Math.round((up / looks) * 1000) / 10 : null,
    ms: up ? Math.round(rows.reduce((sum, row) => sum + row.ms, 0) / up) : null,
  };
};

async function round(ctx, at) {
  const { sites } = await load(ctx);
  const news = [];
  let offline = false;
  let skipped = "";
  for (const site of sites) {
    const done = await lookAt(ctx, site, at);
    if (done.offline) {
      offline = true;
      break;
    }
    if (done.skipped) skipped = done.skipped;
    for (const one of done.news || []) news.push({ site, ...one });
  }
  await change(ctx, (state) => {
    state.sites = state.sites.map(
      (site) => sites.find((row) => row.host === site.host && row.path === site.path) || site,
    );
  });
  if (offline || !sites.length) return { sites, news, offline };
  const down = sites.filter((site) => site.told);
  const cert = sites.filter((site) => certDays(site, at) !== null && certDays(site, at) <= 14);
  await ctx.friday.card({
    level: down.length || cert.length ? "warn" : "good",
    title: down.length
      ? `${down[0].host} is down`
      : cert.length
        ? `The certificate of ${cert[0].host} ends soon`
        : `${sites.length} site(s) answer`,
    text: `${(down.length ? down : cert.length ? cert : sites)
      .slice(0, 4)
      .map((site) => describe(site, at))
      .join(". ")}.`,
    actions: [{ label: "Look again", command: "check_sites" }],
  });
  for (const { site, kind, ms, left } of news.slice(0, 4))
    await ctx.friday.notify(
      kind === "down"
        ? {
            level: "warn",
            title: `${site.host} is down`,
            body: `Two looks in a row failed: ${site.why}.`,
            key: `down:${site.host}:${site.downAt}`,
          }
        : kind === "back"
          ? {
              level: "good",
              title: `${site.host} is back`,
              body: `It was away for ${spell(ms)}.`,
              key: `back:${site.host}:${at}`,
            }
          : {
              level: "warn",
              title: `Renew the certificate of ${site.host}`,
              body:
                left < 0
                  ? "It has ended; browsers warn your visitors."
                  : `It ends in ${left} day(s).`,
              key: `cert:${site.host}:${site.certStep}`,
            },
    );
  return { sites, news, skipped };
}

module.exports = {
  register(ctx) {
    ctx.tools.register("watch_site", async ({ url }) => {
      const site = readSite(url);
      if (site.error) return { ok: false, error: site.error };
      const at = Date.now();
      const first = await lookAt(ctx, site, at);
      const done = await change(ctx, (state) => {
        const left = state.sites.filter((row) => row.host !== site.host || row.path !== site.path);
        if (left.length >= MAX_SITES)
          return { ok: false, error: `I watch ${MAX_SITES} sites already. Take one off first.` };
        state.sites = [...left, site];
        return { ok: true };
      });
      if (!done.ok) return done;
      return {
        ok: true,
        host: site.host,
        up: site.checkedAt ? !site.fails : null,
        answer: site.checkedAt
          ? `I watch it now. ${describe(site, at)}.`
          : `I watch ${site.host} now, but could not look at it yet${first.offline ? " (no internet)" : ""}.`,
      };
    });
    ctx.tools.register("site_status", async ({ days = 30 }) => {
      const { sites } = await load(ctx);
      const at = Date.now();
      const rows = sites.map((site) => ({
        host: site.host,
        path: site.path,
        up: site.checkedAt ? !site.fails : null,
        certDays: certDays(site, at),
        drops: (site.downs || []).filter((row) => at - row.at < days * DAY).length,
        ...uptime(site, days, at),
      }));
      return {
        ok: true,
        sites: rows,
        answer: rows.length
          ? sites
              .map(
                (site, i) =>
                  `- ${describe(site, at)}${rows[i].percent === null ? "" : `; ${rows[i].percent}% up in ${days} days of looking while this PC was on`}`,
              )
              .join("\n")
          : "I watch no site yet. Give me the address of yours.",
      };
    });
    ctx.tools.register("check_sites", async () => {
      const done = await round(ctx, Date.now());
      if (!done.sites.length)
        return { ok: true, answer: "I watch no site yet. Give me the address of yours." };
      if (done.offline)
        return {
          ok: false,
          offline: true,
          error: "This PC has no internet now, so nothing can be said about the sites.",
        };
      if (done.skipped) return { ok: false, needsOwner: true, error: done.skipped };
      return {
        ok: true,
        down: done.sites.filter((site) => site.fails).length,
        answer: done.sites.map((site) => `- ${describe(site, Date.now())}`).join("\n"),
      };
    });
    ctx.tools.register("unwatch_site", ({ url }) =>
      change(ctx, (state) => {
        const wanted = readSite(url).host || String(url).trim().toLowerCase();
        const left = state.sites.filter((row) => row.host !== wanted);
        const removed = left.length !== state.sites.length;
        state.sites = left;
        return {
          ok: true,
          removed,
          answer: removed
            ? `I no longer watch ${wanted}.`
            : `I was not watching ${wanted.slice(0, 80)}.`,
        };
      }),
    );
    ownData(ctx);
  },
  "on-schedule": async (payload, ctx) => {
    const done = await round(ctx, payload.at || Date.now());
    return {
      ok: true,
      sites: done.sites.length,
      news: done.news.length,
      offline: Boolean(done.offline),
    };
  },
  selfTest() {
    return readSite("https://Shop.Example.in/cart").host === "shop.example.in" &&
      readSite("localhost").error &&
      readSite("192.0.2.1").error &&
      spell(5_400_000) === "1 h 30 min"
      ? { ok: true }
      : { ok: false, error: "Addresses are no longer read right." };
  },
};
