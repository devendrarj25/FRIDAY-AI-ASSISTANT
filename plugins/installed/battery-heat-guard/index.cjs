"use strict";
/**
 * Battery and Heat Guard: a word at 20 % and at 80 %, how fast the charge goes, how hot the PC gets and which program
 * takes the power. It reads through FRIDAY's own tools and changes nothing. A PC without a battery is asked once a day.
 */
const kit = require("./kit.cjs");
const { DAY, HOUR, MINUTE, ask, at, change, clip, count, dayOf, each, fail, read, span } = kit;

const T = {
  battery: "tools/system/windows-settings#battery",
  sensors: "tools/system/system-monitor#sensors",
  top: "tools/system/task-manager#top",
};
const KEEP = 30 * DAY;
const fresh = () => ({
  points: [],
  noBattery: 0,
  checked: 0,
  power: "",
  hot: 0,
  health: null,
  trouble: "",
});

const level = (settings, key, usual) => {
  const n = Number(settings[key]);
  return Number.isFinite(n) && n > 0 ? n : usual;
};
const charging = (status) =>
  /charg|ac|full|plugged/i.test(String(status || "")) && !/discharg/i.test(String(status || ""));

/** The curve: every reading of the last day, then one an hour, for 30 days. */
function thin(points, now) {
  const seen = new Set();
  return points.filter((point) => {
    if (now - point.at > KEEP) return false;
    if (now - point.at <= DAY) return true;
    const hour = Math.floor(point.at / HOUR);
    if (seen.has(hour)) return false;
    seen.add(hour);
    return true;
  });
}

/** Percent an hour while on battery (or while charging), from the stretches between two readings that fit together. */
function rate(points, ac) {
  let percent = 0;
  let ms = 0;
  for (let i = 1; i < points.length; i += 1) {
    const [a, b] = [points[i - 1], points[i]];
    const gap = b.at - a.at;
    if (a.ac !== ac || b.ac !== ac || gap <= 0 || gap > 45 * MINUTE) continue;
    const step = ac ? b.p - a.p : a.p - b.p;
    if (step < 0 || (ac && a.p >= 99)) continue;
    percent += step;
    ms += gap;
  }
  return ms >= 20 * MINUTE ? Math.round((percent / (ms / HOUR)) * 10) / 10 : null;
}

async function measure(ctx, now) {
  const [battery, sensors] = await Promise.all([
    ask(ctx, T.battery, {}, 50_000),
    ask(ctx, T.sensors, {}, 50_000),
  ]);
  const celsius = sensors.ok
    ? Number(/(-?\d+)/.exec(String(sensors.value.sensors?.temperature?.value ?? ""))?.[1])
    : NaN;
  // Below 10 or above 120 degrees a board reports a fixed number, not its heat.
  const heat = celsius > 10 && celsius < 120 ? celsius : null;
  const present = battery.ok && battery.value.present !== false;
  const p = Number(battery.value?.chargePercent);
  const point =
    present && battery.value.chargePercent != null && Number.isFinite(p)
      ? { at: now, p, ac: charging(battery.value.status), ...(heat ? { t: heat } : {}) }
      : null;
  change(ctx, fresh, (state) => {
    state.checked = now;
    state.trouble = battery.ok ? "" : clip(battery.error, 200);
    if (battery.ok) state.noBattery = present ? 0 : now;
    if (point) state.points = thin([...state.points, point], now);
    if (heat) state.hot = heat;
    const health = Number(battery.value?.report?.healthPercent);
    if (health > 0) state.health = Math.min(100, Math.round(health));
  });
  return { battery, point, heat, minutes: Number(battery.value?.runtimeMinutes) || null };
}

/** The program that works hardest, asked only when it matters. */
async function eater(ctx) {
  const top = await ask(ctx, T.top, { by: "cpu", limit: 3 }, 50_000);
  const row = top.ok
    ? (top.value.processes || []).find((one) => Number(one.cpuPercent) >= 10)
    : null;
  return row
    ? {
        name: clip(String(row.name).replace(/\.exe$/i, ""), 40),
        percent: Math.round(row.cpuPercent),
      }
    : null;
}

async function warn(ctx, got, now) {
  if (ctx.settings.notices === false) return;
  const { point, heat } = got;
  const low = level(ctx.settings, "low", 20);
  const high = level(ctx.settings, "high", 80);
  const today = dayOf(now);
  const say = (key, title, body, tone = "warn") =>
    ctx.friday.notify({
      key: `${key}:${today}:${Math.floor(now / (6 * HOUR))}`,
      title,
      body,
      level: tone,
    });
  if (point && !point.ac && point.p <= low) {
    const hungry = await eater(ctx);
    await say(
      point.p <= 10 ? "critical" : "low",
      `Battery at ${point.p}%`,
      `Plug in soon.${hungry ? ` ${hungry.name} uses the most right now (${hungry.percent}% of the processor).` : ""}`,
    );
  } else if (point && point.ac && point.p >= high && high < 100 && ctx.settings.unplug !== false)
    await say(
      "high",
      `Battery at ${point.p}%`,
      "You can unplug it; a battery that rests between 20 and 80% lasts longer.",
      "info",
    );
  if (heat && heat >= level(ctx.settings, "heat", 90)) {
    const hungry = await eater(ctx);
    await say(
      "heat",
      `The PC is hot: ${heat}°C`,
      `Check that air can flow.${hungry ? ` ${hungry.name} works the hardest (${hungry.percent}%).` : ""}`,
    );
  }
}

async function showCard(ctx) {
  const state = read(ctx, fresh);
  const last = state.points.at(-1);
  const drain = rate(state.points, false);
  if (!last)
    return ctx.friday.card({
      level: "info",
      title: state.noBattery ? "No battery in this PC" : "Battery",
      text: state.noBattery
        ? `Heat is still watched${state.hot ? `: ${state.hot}°C at the last look` : ""}.`
        : state.trouble
          ? `The battery could not be read: ${state.trouble}`
          : "No reading yet.",
      actions: [{ label: "Look now", command: "battery_now" }],
    });
  const low = !last.ac && last.p <= level(ctx.settings, "low", 20);
  return ctx.friday.card({
    level: low ? "warn" : "good",
    title: `Battery ${last.p}%${last.ac ? ", plugged in" : ""}`,
    text: [
      !last.ac && drain ? `At this pace about ${span((last.p / drain) * HOUR)} left.` : "",
      state.health ? `It still holds ${state.health}% of its first capacity.` : "",
      state.hot ? `${state.hot}°C.` : "",
    ]
      .filter(Boolean)
      .join(" "),
    metrics: {
      Charge: `${last.p}%`,
      ...(drain ? { "Uses an hour": `${drain}%` } : {}),
      ...(state.health ? { Health: `${state.health}%` } : {}),
    },
    actions: [
      { label: "Look now", command: "battery_now" },
      { label: "What uses it", command: "power_eaters" },
      { label: "30 days", command: "battery_report", args: { days: 30 } },
    ],
  });
}

async function look(ctx, now) {
  const got = await measure(ctx, now);
  await warn(ctx, got, now);
  await showCard(ctx);
  return got;
}

/** How long to wait until the next reading: often on battery, seldom on the mains, once a day without a battery. */
function dueIn(state) {
  if (state.noBattery) return DAY;
  if (state.trouble) return HOUR;
  const last = state.points.at(-1);
  const onBattery = state.power ? state.power === "battery" : last && !last.ac;
  return onBattery ? 10 * MINUTE : 30 * MINUTE;
}

module.exports = {
  "on-power": async (payload, ctx) => {
    const last = each(payload).at(-1);
    const known = ["battery", "ac"].includes(last.state) ? last.state : "";
    if (known)
      change(ctx, fresh, (state) => {
        state.power = known;
      });
    if (last.state === "suspend") return { ok: true };
    const now = at(last);
    // The plug moves in and out: one reading in two minutes is enough.
    if (now - read(ctx, fresh).checked < 2 * MINUTE) return { ok: true, soon: true };
    await look(ctx, now);
    return { ok: true };
  },
  "on-schedule": async (payload, ctx) => {
    const now = at(payload);
    const state = read(ctx, fresh);
    if (now - state.checked < dueIn(state) - MINUTE && now >= state.checked)
      return { ok: true, waits: true };
    const got = await look(ctx, now);
    return { ok: true, read: Boolean(got.point) };
  },

  register(ctx) {
    ctx.tools.register("battery_now", async () => {
      const got = await look(ctx, Date.now());
      if (!got.battery.ok)
        return { ...got.battery, error: `The battery could not be read: ${got.battery.error}` };
      if (!got.point)
        return {
          ok: true,
          present: false,
          temperature: got.heat,
          answer: `This PC has no battery.${got.heat ? ` It is ${got.heat}°C.` : ""}`,
        };
      const state = read(ctx, fresh);
      const drain = rate(state.points, false);
      const left = got.minutes ? got.minutes * MINUTE : drain ? (got.point.p / drain) * HOUR : 0;
      return {
        ok: true,
        present: true,
        percent: got.point.p,
        pluggedIn: got.point.ac,
        minutesLeft: got.point.ac || !left ? null : Math.round(left / MINUTE),
        temperature: got.heat,
        answer: `${got.point.p}%, ${got.point.ac ? "plugged in" : left ? `about ${span(left)} left` : "on battery"}.${got.heat ? ` ${got.heat}°C.` : ""}`,
      };
    });
    ctx.tools.register("power_eaters", async () => {
      const top = await ask(ctx, T.top, { by: "cpu", limit: 5 }, 50_000);
      if (!top.ok) return { ...top, error: `The programs could not be read: ${top.error}` };
      const rows = (top.value.processes || []).slice(0, 5).map((one) => ({
        name: clip(one.name, 60),
        processorPercent: one.cpuPercent,
        memoryMB: one.memoryMB,
      }));
      return {
        ok: true,
        programs: rows,
        answer: rows.length
          ? `Works the hardest: ${rows.map((row) => `${row.name} ${row.processorPercent}%`).join(", ")}.`
          : "Nothing works hard right now.",
      };
    });
    ctx.tools.register("battery_report", ({ days = 7 }) => {
      const state = read(ctx, fresh);
      const points = state.points.filter((point) => Date.now() - point.at <= days * DAY);
      if (points.length < 2)
        return {
          ok: true,
          readings: points.length,
          answer: state.noBattery
            ? "This PC has no battery."
            : "There are not enough readings yet; they come every 10 to 30 minutes.",
        };
      const drain = rate(points, false);
      const fill = rate(points, true);
      const heats = points.filter((point) => point.t).map((point) => point.t);
      const step = Math.max(1, Math.ceil(points.length / 48));
      return {
        ok: true,
        readings: points.length,
        usesPerHour: drain,
        chargesPerHour: fill,
        lowest: Math.min(...points.map((point) => point.p)),
        hottest: heats.length ? Math.max(...heats) : null,
        healthPercent: state.health,
        curve: points
          .filter((_, i) => i % step === 0)
          .map((point) => ({
            at: `${dayOf(point.at)} ${kit.clockOf(point.at)}`,
            percent: point.p,
            pluggedIn: point.ac,
          })),
        answer: [
          `${count(points.length, "reading")} in ${count(days, "day")}.`,
          drain
            ? `On battery it uses ${drain}% an hour, so a full one lasts about ${span((100 / drain) * HOUR)}.`
            : "It was hardly used on battery.",
          fill ? `Charging adds ${fill}% an hour.` : "",
          heats.length ? `Hottest: ${Math.max(...heats)}°C.` : "This PC does not show its heat.",
          state.health ? `It holds ${state.health}% of its first capacity.` : "",
        ]
          .filter(Boolean)
          .join(" "),
      };
    });
    ctx.tools.register("saver_plan", async () => {
      const state = read(ctx, fresh);
      const last = state.points.at(-1);
      if (state.noBattery && !last)
        return { ok: true, answer: "This PC has no battery, so there is nothing to save." };
      const hungry = await eater(ctx);
      const steps = [
        hungry && {
          what: `Close ${hungry.name} if you do not need it (${hungry.percent}% of the processor).`,
        },
        { what: "Lower the brightness to 40%.", say: "set brightness to 40" },
        { what: "Use the power saver plan.", say: "set power plan to power saver" },
        { what: "Switch keyboard light, Bluetooth and unused USB devices off." },
      ].filter(Boolean);
      return {
        ok: true,
        steps,
        answer: steps.map((step, i) => `${i + 1}. ${step.what}`).join("\n"),
      };
    });
    kit.dataDoors(ctx, fresh);
  },
  selfTest() {
    const start = new Date(2026, 0, 5, 10).getTime();
    const points = [90, 85, 80, 75].map((p, i) => ({ at: start + i * 20 * MINUTE, p, ac: false }));
    const kept = thin(
      [
        { at: start - 40 * DAY, p: 1 },
        ...[0, 10, 20].map((m) => ({ at: start - 5 * DAY + m * MINUTE, p: 2 })),
        ...points,
      ],
      start + HOUR,
    );
    return rate(points, false) === 15 &&
      rate(points, true) === null &&
      kept.length === 5 &&
      charging("Charging") &&
      !charging("Discharging")
      ? { ok: true }
      : fail("The battery curve is not read right.");
  },
};
