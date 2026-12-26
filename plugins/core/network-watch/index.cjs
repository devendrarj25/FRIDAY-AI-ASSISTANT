// FRIDAY · Network Watch
//
// Writes down every time the internet went and came back, says why it is down (this PC, the Wi-Fi, the router, the name
// service or the line behind it), and notices when a VPN dropped. It looks when Windows says something changed or when
// it is asked; it never scans the network.

const EMPTY = { outages: [], downAt: 0, vpn: "", checks: [] };
const DAY = 86_400_000;
const KIT = "tools/network/network-doctor";
/** Big plain sites, so one that is down does not read as no internet. */
const HOSTS = ["www.google.com", "www.microsoft.com", "www.wikipedia.org"];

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

const spell = (ms) => {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 90) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
const VPN = /vpn|wireguard|openvpn|wg\d|tun\d|tap|nordlynx|proton|warp|tailscale|zerotier/i;
const vpnOf = (local) => (local.lan || []).find((row) => VPN.test(row.name))?.name || "";

/** Goes from this PC outwards and stops at the first thing that is broken. */
function reason({ local, wifi, reach, line }) {
  const real = (local.ok ? local.value.lan || [] : []).filter((row) => !VPN.test(row.name));
  if (local.ok && !real.length)
    return {
      where: "this PC",
      why: "no Wi-Fi or cable is connected to this PC",
      fix: "Turn Wi-Fi on (or flight mode off), or plug the cable in.",
    };
  if (real.length && real.every((row) => /^169\.254\./.test(row.address)))
    return {
      where: "the router",
      why: "the router gave this PC no address",
      fix: "Switch the router off for ten seconds, then connect again.",
    };
  const checks = reach.ok ? reach.value.results || [] : [];
  const named = checks.some((row) => row.dns?.ok);
  if (reach.ok && reach.value.online) {
    const slow = reach.value.avgLatencyMs > 900;
    const weak = wifi.ok && wifi.value.signal != null && wifi.value.signal < 40;
    return slow || weak
      ? {
          where: weak ? "the Wi-Fi" : "the line",
          online: true,
          why: weak
            ? `the Wi-Fi signal is weak (${wifi.value.signal}%)`
            : `it works but slowly (${reach.value.avgLatencyMs} ms for one answer)`,
          fix: weak
            ? "Move closer to the router or use the 5 GHz network near it."
            : "Pause big downloads and test again in a few minutes.",
        }
      : { where: "", online: true, why: "The internet works", fix: "" };
  }
  if (checks.length && !named)
    return line.ok
      ? {
          where: "the name service (DNS)",
          why: "the line works, but names of sites are not found",
          fix: "Clear the DNS cache; if that does not help, set the DNS of this PC to 1.1.1.1 or 8.8.8.8.",
          flush: true,
        }
      : {
          where: "the line",
          why: "this PC reaches the router, but nothing behind it answers",
          fix: "Look at the lights of the router and restart it. If it stays down, the provider has a fault: use the phone's hotspot.",
        };
  if (named)
    return {
      where: "the sites or a filter",
      why: "names are found but no site answers",
      fix: "A sign-in page of the Wi-Fi, a firewall or a VPN may stand in between: open any http page once, or switch the VPN off.",
    };
  return {
    where: "unknown",
    why: "the checks gave no clear answer",
    fix: "Restart the router and look again.",
  };
}

async function diagnose(ctx) {
  const ask = (id, args = {}) => ctx.friday.tool(id, args);
  const [local, wifi, reach, line] = await Promise.all([
    ask(`${KIT}#local_ip`),
    ask("tools/system/windows-settings#wifi_status"),
    ask(`${KIT}#diagnostics`, { hosts: HOSTS }),
    ask(`${KIT}#tcp_check`, { host: "1.1.1.1", port: 443 }),
  ]);
  if (!local.ok && !reach.ok)
    return {
      ok: false,
      dryRun: reach.dryRun,
      offline: true,
      error: reach.error || "The network checks gave no answer.",
    };
  const found = reason({ local, wifi, reach, line });
  return {
    ok: true,
    online: Boolean(found.online),
    ...found,
    vpn: local.ok ? vpnOf(local.value) : "",
  };
}

async function tellReason(ctx, found, title) {
  await ctx.friday.card({
    level: found.online ? "good" : "warn",
    title,
    text: `${found.where ? `The fault is at ${found.where}: ` : ""}${found.why}. ${found.fix}`.trim(),
    actions: [
      ...(found.flush ? [{ label: "Clear the DNS cache", command: "clear_dns" }] : []),
      { label: "Check again", command: "why_offline" },
    ],
  });
}

async function noteVpn(ctx, local) {
  if (!local.ok || ctx.settings.watchVpn === false) return;
  const now = vpnOf(local.value);
  const before = await change(ctx, (state) => {
    const old = state.vpn;
    state.vpn = now;
    return old;
  });
  if (typeof before === "string" && before && !now)
    await ctx.friday.notify({
      level: "warn",
      title: "The VPN is off",
      body: `${before} was connected and is gone, so your traffic goes over the plain line now.`,
      key: "vpn",
    });
}

module.exports = {
  register(ctx) {
    ctx.tools.register("why_offline", async () => {
      const found = await diagnose(ctx);
      if (!found.ok) return found;
      await tellReason(
        ctx,
        found,
        found.online ? "The internet works" : "Why there is no internet",
      );
      return {
        ...found,
        answer:
          `${found.where && !found.online ? `The fault is at ${found.where}: ` : ""}${found.why}. ${found.fix}`.trim(),
      };
    });
    ctx.tools.register("outages", async ({ days = 30 }) => {
      const state = await load(ctx);
      const now = Date.now();
      const rows = state.outages.filter((row) => row.at >= now - days * DAY);
      const total = rows.reduce((sum, row) => sum + row.ms, 0);
      const worst = rows.reduce((a, b) => (b.ms > (a?.ms || 0) ? b : a), null);
      const when = (at) =>
        new Date(at).toLocaleString("en-IN", {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        });
      return {
        ok: true,
        count: rows.length,
        totalMinutes: Math.round(total / 60_000),
        outages: rows.slice(-30).reverse(),
        ...(state.downAt ? { downSince: state.downAt } : {}),
        answer: [
          state.downAt ? `The internet is down since ${when(state.downAt)}.` : "",
          rows.length
            ? `In ${days} days it dropped ${rows.length} time(s), ${spell(total)} in all; the longest was ${spell(worst.ms)} on ${when(worst.at)}.${rows.length >= 5 ? " That is worth a complaint: these times are your proof for the provider." : ""}`
            : `I noticed no outage in ${days} days.`,
        ]
          .filter(Boolean)
          .join(" "),
      };
    });
    ctx.ipc.register("clear_dns", async () => {
      const done = await ctx.friday.tool("tools/system/windows-repair#flush_dns", {});
      return done.ok ? { ok: true, answer: done.value.meaning } : done;
    });
    ownData(ctx);
  },
  "on-network": async (payload, ctx) => {
    let back = null;
    for (const row of payload.batch || [payload])
      await change(ctx, (state) => {
        const at = row.at || Date.now();
        if (row.online === false) state.downAt ||= at;
        else if (state.downAt) {
          back = { at: state.downAt, ms: Math.max(0, at - state.downAt) };
          state.outages = [...state.outages, back]
            .filter((one) => at - one.at < 90 * DAY)
            .slice(-400);
          state.downAt = 0;
        }
      });
    if (payload.online === false) {
      const found = await diagnose(ctx);
      if (found.ok && !found.online) {
        await change(ctx, (state) => {
          state.why = found.where;
        });
        await tellReason(ctx, found, "The internet is gone");
      }
      return { ok: true, online: false, where: found.where || "" };
    }
    if (back) {
      const long = back.ms >= (ctx.settings.tellAfterMinutes ?? 5) * 60_000;
      await ctx.friday.card({
        level: "good",
        title: "The internet is back",
        text: `It was gone for ${spell(back.ms)}.`,
        actions: [{ label: "All outages", command: "outages" }],
      });
      if (long)
        await ctx.friday.notify({
          level: "good",
          title: "The internet is back",
          body: `It was gone for ${spell(back.ms)}.`,
          key: `back-${back.at}`,
        });
    }
    await noteVpn(ctx, await ctx.friday.tool(`${KIT}#local_ip`, {}));
    return { ok: true, online: true, ...(back ? { outageMs: back.ms } : {}) };
  },
  selfTest() {
    const lan = { ok: true, value: { lan: [{ name: "Wi-Fi", address: "192.0.2.5" }] } };
    const none = { ok: false };
    const dead = { ok: true, value: { online: false, results: [{ dns: { ok: false } }] } };
    const dns = reason({ local: lan, wifi: none, reach: dead, line: { ok: true } });
    const down = reason({ local: lan, wifi: none, reach: dead, line: none });
    return dns.flush && down.where === "the line"
      ? { ok: true }
      : { ok: false, error: "The reasons came out wrong." };
  },
};
