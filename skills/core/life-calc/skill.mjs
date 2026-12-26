// FRIDAY · skill: life-calc
// Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
// Fuel and trip cost, electricity cost of appliances. Everyday running costs worked out exactly.
// It holds 2 small tools (parts). A request that names one runs it; otherwise every tool whose topic matches the
// request runs, the first answer is the main result and the others are listed under "also". Pass part to pick one.

/** Numbers and units said in Hindi or Hinglish, in the words the tools below read. */
const units = (text) =>
  text
    .replace(/[०-९]/g, (digit) => String("०१२३४५६७८९".indexOf(digit)))
    .replace(/(\d)\s*(?:लाख)/g, "$1 lakh")
    .replace(/(\d)\s*(?:करोड़|करोड़)/g, "$1 crore")
    .replace(/(\d)\s*(?:हज़ार|हज़ार|हजार|hazaa?r|hajaa?r)(?![a-z])/gi, "$1 thousand")
    .replace(/(\d)\s*(?:प्रतिशत|फ़ीसदी|फीसदी|pratishat|feesadi)/gi, "$1%")
    .replace(/(\d)\s*(?:सालों|साल|वर्षों|वर्ष|saal|varsh)(?![a-z])/gi, "$1 years")
    .replace(/(\d)\s*(?:महीनों|महीने|महीना|माह|mahine|mahina|maheene)(?![a-z])/gi, "$1 months")
    .replace(/(\d)\s*(?:दिनों|दिन|din)(?![a-z])/gi, "$1 days")
    .replace(/(\d)\s*(?:घंटे|घंटा|ghante|ghanta)(?![a-z])/gi, "$1 hours")
    .replace(/(\d)\s*(?:मिनट|minat)(?![a-z])/gi, "$1 minutes")
    .replace(/(\d)\s*(?:किलोमीटर|किमी)/g, "$1 km")
    .replace(/(\d)\s*(?:किलोग्राम|किलो|kilo)(?![a-z])/gi, "$1 kg")
    .replace(/(\d)\s*(?:सेंटीमीटर|सेमी)/g, "$1 cm");
const heard = units;

const PARTS = [
  {
    id: "fuel-trip",
    lead: /petrol|diesel|\bcng\b|fuel|पेट्रोल|डीज़ल/,
    gate: /fuel|petrol|diesel|cng|mileage|kmpl|trip cost|road trip|toll/,
    run: (() => {
      // Trip cost: fuel needed and its price for a distance, split between travellers, with tolls.
      const r2 = (n) => Math.round(n * 100) / 100;
      async function run(input = {}) {
        const t = String(input?.prompt ?? input?.text ?? "")
          .toLowerCase()
          .replace(/₹|\brs\b\.?|\binr\b|,/g, " ");
        const get = (key, re) =>
          input[key] != null ? Number(input[key]) : Number((re.exec(t) ?? [])[1]);
        const km = get("km", /(\d+(?:\.\d+)?)\s*(?:km|kms|kilomet\w+)(?!\s*\/\s*h|ph)/);
        const mileage =
          get(
            "mileage",
            /(\d+(?:\.\d+)?)\s*(?:kmpl|km\s*\/\s*l|km per l\w*|mileage)|mileage\s*(?:of|is|=|:)?\s*(\d+(?:\.\d+)?)/,
          ) || Number((/mileage\s*(?:of|is|=|:)?\s*(\d+(?:\.\d+)?)/.exec(t) ?? [])[1]);
        const price =
          get(
            "price",
            /(?:petrol|diesel|fuel|cng)?\s*(?:price|rate|at)?\s*(?:of|is|=|:)?\s*(\d+(?:\.\d+)?)\s*(?:\/\s*l|per l\w*|a litre|\/litre)/,
          ) || Number((/(?:petrol|diesel|fuel|price)\D{0,12}(\d+(?:\.\d+)?)/.exec(t) ?? [])[1]);
        const people =
          get(
            "people",
            /(\d+)\s*(?:people|persons?|friends|passengers|members|log|logon|jan|लोग)(?![a-z])/,
          ) || 1;
        const tolls = get("tolls", /tolls?\s*(?:of|is|=|:)?\s*(\d+(?:\.\d+)?)/) || 0;
        const roundTrip = /round.?trip|return|both ways|up and down/.test(t) || input.roundTrip;
        if (![km, mileage, price].every((x) => Number.isFinite(x) && x > 0)) {
          return {
            ok: false,
            error:
              "Give distance, mileage and fuel price, e.g. 450 km, mileage 15 kmpl, petrol 105 per litre, 4 people.",
          };
        }
        const dist = km * (roundTrip ? 2 : 1);
        const litres = dist / mileage;
        const fuel = litres * price;
        const total = fuel + tolls;
        return {
          ok: true,
          distanceKm: dist,
          litres: r2(litres),
          fuelCost: r2(fuel),
          tolls,
          totalCost: r2(total),
          perPerson: r2(total / people),
          costPerKm: r2(total / dist),
          answer: `${dist} km${roundTrip ? " (round trip)" : ""} at ${mileage} km/l needs ${r2(litres)} litres: ${tolls ? `fuel ₹${r2(fuel)} + tolls ₹${tolls} = ` : ""}₹${r2(total)}${people > 1 ? `; ₹${r2(total / people)} each for ${people}` : ""}.`,
        };
      }

      return run;
    })(),
  },
  {
    id: "power-cost",
    lead: /electricity|\bbijli\b|kwh|बिजली|\d\s*units?\b.*\bbill\b|\bbill\b.*\d\s*units?\b/,
    gate: /electricity|power cost|kwh|watts?|units? consumed|energy cost|bijli|light bill|\bac\b|\bfan\b|geyser|heater|fridge|tariff|per unit|appliance/,
    run: (() => {
      // Electricity cost: units (kWh) and rupees for an appliance by its power rating or a typical wattage.
      const TYPICAL = {
        "led bulb": 9,
        bulb: 9,
        fan: 75,
        "ceiling fan": 75,
        "tube light": 36,
        tv: 100,
        television: 100,
        laptop: 60,
        desktop: 200,
        computer: 200,
        router: 10,
        fridge: 150,
        refrigerator: 150,
        "washing machine": 500,
        iron: 1000,
        geyser: 2000,
        "water heater": 2000,
        microwave: 1200,
        mixer: 500,
        "air conditioner": 1500,
        ac: 1500,
        "1.5 ton ac": 1500,
        "1 ton ac": 1100,
        "2 ton ac": 2000,
        cooler: 200,
        "water pump": 750,
        motor: 750,
        heater: 1500,
        charger: 10,
      };
      const r2 = (n) => Math.round(n * 100) / 100;

      async function run(input = {}) {
        const t = String(input?.prompt ?? input?.text ?? "")
          .toLowerCase()
          .replace(/₹|\brs\b\.?|\binr\b|,/g, " ");
        let watts =
          input.watts != null
            ? Number(input.watts)
            : Number((/(\d+(?:\.\d+)?)\s*(?:w|watts?)\b/.exec(t) ?? [])[1]);
        const kw = Number((/(\d+(?:\.\d+)?)\s*kw\b/.exec(t) ?? [])[1]);
        let name = null;
        if (!(watts > 0) && kw > 0) watts = kw * 1000;
        if (!(watts > 0)) {
          name =
            Object.keys(TYPICAL)
              .sort((a, b) => b.length - a.length)
              .find((k) => new RegExp(`\\b${k.replace(/\./g, "\\.")}\\b`).test(t)) ?? null;
          if (name) watts = TYPICAL[name];
        }
        const hours =
          input.hoursPerDay != null
            ? Number(input.hoursPerDay)
            : Number((/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/.exec(t) ?? [])[1]);
        // "8 per unit", "6.5 rs unit", "8 rupaye unit", "rate 7", "at 7.5": the price of one unit in the ways it is said.
        const saidRate = Number(
          input.rate ??
            [
              /(\d+(?:\.\d+)?)\s*(?:rupees?|rupaye?|रुपये)?\s*(?:\/\s*unit|per unit|a unit|prati unit|\/kwh|per kwh|unit\b(?!s))/,
              /(?:rate|tariff|unit price)\s*(?:of|is|=|:)?\s*(\d+(?:\.\d+)?)/,
              /\bat\s+(\d+(?:\.\d+)?)(?!\s*(?:hours?|hrs?|h\b|days?|w\b|watts?|:|am|pm))/,
            ]
              .map((one) => one.exec(t)?.[1])
              .find(Boolean) ??
            NaN,
        );
        const rate = saidRate > 0 ? saidRate : 8;
        const assumed =
          saidRate > 0 ? "" : " (a usual rate, not yours; the rate stands on your bill)";
        const used = Number(input.units ?? /(\d+(?:\.\d+)?)\s*(?:units?|kwh)\b/.exec(t)?.[1]);
        // "250 units ka bill": the units are known already.
        if (!(watts > 0) && !(hours > 0) && used > 0 && used !== saidRate)
          return {
            ok: true,
            kwh: used,
            cost: r2(used * rate),
            ratePerUnit: rate,
            answer: `${used} units at ₹${rate} a unit are ₹${r2(used * rate)}${assumed}. A real bill adds a fixed charge and duty, and most states charge by slabs.`,
          };
        const saidDays = Number(input.days ?? /(\d+)\s*days?/.exec(t)?.[1]) || 0;
        const days = saidDays || (/month/.test(t) ? 30 : 1);
        if (!(watts > 0) || !(hours > 0))
          return {
            ok: false,
            error:
              "Give an appliance or its watts and the hours per day, e.g. 1.5 ton AC 8 hours, rate 8 per unit, 30 days.",
          };
        const units = (watts / 1000) * hours * days;
        return {
          ok: true,
          watts,
          assumedTypicalWatts: Boolean(name),
          kwh: r2(units),
          cost: r2(units * rate),
          ratePerUnit: rate,
          days,
          answer: `${name ? `A typical ${name.replace(/\bac\b/, "AC")} draws about ${watts} W. ` : ""}${watts} W for ${hours} h${days > 1 ? ` a day, ${days} days` : ""} = ${r2(units)} units (kWh), about ₹${r2(units * rate)} at ₹${rate} a unit${assumed}.${days === 1 ? ` In 30 days: ${r2(units * 30)} units, about ₹${r2(units * 30 * rate)}.` : ""}`,
        };
      }

      return run;
    })(),
  },
  {
    id: "trv-city-hours",
    only: true,
    lead: /walk(?:ing)?(?: time)?\b.*\bkm|\bkm\b.*\b(?:walk|paidal)|paidal|पैदल/,
    async run(input) {
      const km = Number(
        input.km ??
          /(\d+(?:\.\d+)?)\s*(?:km|kms|kilomet|किमी|किलोमीटर)/i.exec(input.prompt ?? "")?.[1],
      );
      const extra = Number(input.bufferPct ?? 20);
      if (!(km > 0))
        return { ok: false, needsInput: ["km"], error: "How many kilometres is the walk?" };
      const minutes = Math.round((km / 5) * 60);
      const slow = Math.round(minutes * (1 + extra / 100));
      return {
        ok: true,
        answer: `${km} km on foot take about ${minutes} minutes at 5 km an hour, ${slow} with stops and crossings (${extra}% more).`,
        km,
        minutes,
        withBuffer: slow,
      };
    },
  },
  {
    id: "trv-daily-budget",
    only: true,
    lead: /(?:trip|travel|holiday|daily|per day|tour).*budget|budget.*(?:per day|a day|daily|trip|din|days)|ट्रिप.*बजट|बजट.*दिन/,
    async run(input) {
      const said = String(input.prompt ?? "")
        .toLowerCase()
        .replace(/(\d),(?=\d)/g, "$1");
      const SCALE = { k: 1e3, thousand: 1e3, hazar: 1e3, hazaar: 1e3, lakh: 1e5, lac: 1e5 };
      const days = Number(input.days ?? /(\d+)\s*-?\s*(?:days?|din|nights?|दिन)/.exec(said)?.[1]);
      const money =
        /(\d+(?:\.\d+)?)\s*(k|thousand|hazaar|hazar|lakh|lac)?\b(?!\s*-?\s*(?:days?|din|nights?|log|people|दिन|लोग))/.exec(
          said,
        );
      const amount = Number(
        input.amount ?? (money ? Number(money[1]) * (SCALE[money[2]] ?? 1) : NaN),
      );
      if (!(amount > 0))
        return {
          ok: false,
          needsInput: ["amount"],
          error: "How much money is there for the trip?",
        };
      if (!(days >= 1)) return { ok: false, needsInput: ["days"], error: "For how many days?" };
      const daily = Math.round(amount / days);
      const part = (share) => Math.round(daily * share);
      const split = { stay: part(0.45), food: part(0.3), local: part(0.15), spare: part(0.1) };
      return {
        ok: true,
        answer: `${daily} a day for ${days} days. A start: stay ${split.stay}, food ${split.food}, local travel ${split.local}, spare ${split.spare}.`,
        amount,
        days,
        daily,
        split,
      };
    },
  },
  {
    id: "trv-tip-table",
    only: true,
    lead: /\btips?\b.*(?:bill|\d)|bill.*\btip\b|टिप/,
    async run(input) {
      const said = String(input.prompt ?? "").replace(/(\d),(?=\d)/g, "$1");
      const own = Number(
        input.percent ?? /(\d+(?:\.\d+)?)\s*(?:%|percent|प्रतिशत)/i.exec(said)?.[1],
      );
      const amount = Number(
        input.amount ?? /(\d+(?:\.\d+)?)(?!\s*(?:%|percent|प्रतिशत|\d|\.))/i.exec(said)?.[1],
      );
      if (!(amount > 0))
        return { ok: false, needsInput: ["amount"], error: "How much is the bill?" };
      const cents = (value) => Math.round(value * 100) / 100;
      const tips = (own > 0 ? [own] : [5, 10, 12, 15, 18, 20]).map((pct) => ({
        pct,
        tip: cents((amount * pct) / 100),
        total: cents(amount * (1 + pct / 100)),
      }));
      return {
        ok: true,
        answer: `On ${amount}: ${tips.map((one) => `${one.pct}% is ${one.tip} (together ${one.total})`).join(", ")}. In India look first whether a service charge is on the bill already; it is yours to refuse.`,
        amount,
        tips,
      };
    },
  },
  {
    id: "trv-weight-pack",
    only: true,
    lead: /(?:pack|bag|baggage|luggage|suitcase|saman|सामान)\w*.*(?:weigh|weight|wazan|kg|वज़?न)|weight of my (?:bag|luggage)/,
    async run(input) {
      const said = String(input.prompt ?? "");
      const body = String(input.text ?? /^[^\n]*?[:\n]\s*([\s\S]+)$/.exec(said)?.[1] ?? "");
      const items = body
        .split(/\r?\n|,(?!\d)|;/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const match =
            /(\d+(?:\.\d+)?)\s*(kg|g|gm|grams?|kilos?|किलो|ग्राम)?(?:\s*[x×]\s*(\d+))?\s*$/i.exec(
              line,
            );
          const grams = match
            ? Number(match[1]) *
              (/^k|किलो/i.test(match[2] ?? "") ? 1000 : 1) *
              Number(match[3] ?? 1)
            : null;
          return {
            item: (match ? line.slice(0, match.index) : line).replace(/[\s:=-]+$/, ""),
            grams,
          };
        });
      const unknown = items.filter((one) => !(one.grams > 0)).map((one) => one.item);
      if (!items.length || unknown.length === items.length)
        return {
          ok: false,
          needsInput: ["text"],
          error: "I need the things with their weight, like shoes 900 g, laptop 1.8 kg.",
        };
      const head = said.slice(0, body ? said.lastIndexOf(body) : undefined);
      const limit = /(\d+(?:\.\d+)?)\s*(?:kg|kilo|किलो)/i.exec(head)?.[1];
      const cap = Number(input.capGrams ?? (limit ? Number(limit) * 1000 : NaN));
      const total = items.reduce((sum, one) => sum + (one.grams ?? 0), 0);
      const kg = (grams) => `${Math.round(grams / 10) / 100} kg`;
      return {
        ok: true,
        answer: `Together ${kg(total)}${cap > 0 ? `: ${total > cap ? `${kg(total - cap)} over` : `${kg(cap - total)} under`} the limit of ${kg(cap)}` : ". Tell me the airline's limit to compare (it stands on the ticket)"}.${unknown.length ? ` Without a weight: ${unknown.join(", ")}.` : ""}`,
        totalGrams: total,
        ...(cap > 0 ? { capGrams: cap, over: total > cap } : {}),
        items,
        unknown,
      };
    },
  },
];

/** What to ask for when the tool that was meant lacks something. */
const NEEDS = {
  "fuel-trip": ["mileage"],
  "power-cost": ["watts"],
};
/** "What is a cron schedule" asks what it is, not for one to be read. */
const ASKS_ABOUT =
  /^\s*(?:what (?:is|are)|what's|how do(?:es)?|why)\b(?!.*\b(?:my|mine|this|these)\b)|(?:kya|क्या) (?:hai|hota|hoti|होता|होती)\s*\??\s*$/;

/** What to say when no tool could answer: the one that named a real fault speaks, else what this skill does and how to ask. */
const ABOUT =
  "Fuel and trip cost, electricity cost of appliances: that is what this skill does. Say it like: trip budget 15000 for 3 days.";
function whatFits(misses) {
  const said = [...new Set(misses.map((miss) => miss.result?.error).filter(Boolean))];
  const fault = said.find((line) => !/^(?:Give|Say|Need|Try|Paste|No )/.test(line));
  return fault ?? (said.length === 1 ? said[0] : ABOUT);
}

// `agent` names who asks; it is no value for a tool.
const PLAIN = new Set(["prompt", "text", "previous", "agent"]);

export async function run(input = {}) {
  const wanted = input?.part != null ? String(input.part) : "";
  const said = String(input?.prompt ?? "");
  // What is asked may be said in Hindi or Hinglish; `heard` puts it into the words the tools below read.
  if (said && !wanted) input = { ...input, prompt: heard(said.normalize("NFC")) };
  const prompt = String(input?.prompt ?? input?.text ?? "").toLowerCase();
  const structured = Object.keys(input ?? {}).some((k) => !PLAIN.has(k));
  const chosen = wanted ? PARTS.filter((p) => p.id === wanted) : PARTS;
  if (wanted && !chosen.length) {
    return {
      ok: false,
      error: `Unknown part "${wanted}". Parts: ${PARTS.map((p) => p.id).join(", ")}.`,
    };
  }
  // The tool whose own words stand in the request leads, and when it lacks something it asks: no other one answers for it.
  const leads = wanted ? [] : PARTS.filter((p) => p.lead?.test(prompt));
  const named = leads.find((p) => p.only) ?? leads[0] ?? null;
  const order = named?.only
    ? [named]
    : named
      ? [named, ...chosen.filter((p) => p !== named)]
      : chosen;
  const hits = [];
  const misses = [];
  for (const p of order) {
    if (p !== named && !wanted && (p.only || (p.gate && !structured && !p.gate.test(prompt))))
      continue;
    let r;
    try {
      r = await p.run(input);
    } catch (error) {
      r = { ok: false, error: String(error?.message ?? error) };
    }
    if (r && r.ok === true) hits.push({ part: p.id, result: r });
    else misses.push({ part: p.id, result: r });
    if (p === named && !hits.length) {
      const lacks = ASKS_ABOUT.test(prompt) ? [] : (NEEDS[p.id] ?? []);
      const needsInput = r?.needsInput ?? (typeof lacks === "function" ? lacks(prompt) : lacks);
      return { ...(r ?? {}), ok: false, part: p.id, ...(needsInput.length ? { needsInput } : {}) };
    }
  }
  if (!hits.length) {
    if (wanted) return { ...(misses[0]?.result ?? { ok: false }), ok: false, part: wanted };
    return {
      ok: false,
      error: whatFits(misses),
      parts: PARTS.map((p) => p.id),
    };
  }
  const [first, ...rest] = hits;
  const out = { ...first.result, part: first.part };
  if (rest.length) out.also = rest.map((h) => ({ part: h.part, answer: h.result.answer ?? null }));
  return out;
}

export default run;
