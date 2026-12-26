// FRIDAY · skill: home-planner
// Runs a home: chores spread fairly, a cleaning rhythm, envelopes for the month's money, a packing list by days and
// weather, watering, water use, and how long appliances last. Runs in the sandbox, offline.
import { amountFor, amounts, inr, number, rateFor, round } from "./lib/words.mjs";
import { need, skillOf } from "./lib/parts.mjs";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const listIn = (input, raw) =>
  input.text !== undefined
    ? String(input.text)
    : raw.includes(":")
      ? raw.slice(raw.indexOf(":") + 1)
      : "";
const items = (source) =>
  source
    .split(/\n|,|;|\saur\s|\sand\s/)
    .map((one) => one.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter((one) => one.length > 1);

const PARTS = [
  {
    id: "chores",
    was: ["hom-chore-roster"],
    gate: /chore|roster|ghar ke kaam|ghar ka kaam|kaam baant|काम बाँट|काम बांट|घर के काम/,
    run(input, text, raw) {
      const who = (
        input.people
          ? [input.people].flat().map(String)
          : (/(?:between|among|for|ke beech|mein|me)\s+([^:]+?)(?:\s*:|$)/i
              .exec(raw)?.[1]
              ?.split(/,|\sand\s|\saur\s|&/) ?? [])
      )
        .map((one) => one.replace(/\b(?:the|my|ghar|ke|kaam|baant|do)\b/gi, "").trim())
        .filter((one) => /^[\p{L}]/u.test(one) && one.split(" ").length < 3);
      // "chores: jhadu, bartan for Raj, Asha": who does them stands behind the last "for", not among the chores.
      const list = listIn(input, raw);
      const behind = who.length ? /\s+(?:for|among|between)\s+([^:]+)$/i.exec(list) : null;
      const chores = items(behind ? list.slice(0, behind.index) : list);
      if (!chores.length)
        return need(
          "text",
          "I need the chores, for example: chore roster for Asha, Ravi and Meena: dishes daily, sweeping daily, laundry, bathroom, bins, plants.",
        );
      const heavy = /bathroom|mop|laundry|kapde|toilet|fan|deep|window|cook/i;
      const daily = chores
        .filter((one) => /daily|every day|roz|har din/i.test(one))
        .map((one) => one.replace(/\s*(?:daily|every day|roz|har din)/i, ""));
      const weekly = chores
        .filter((one) => !/daily|every day|roz|har din/i.test(one))
        .sort((a, b) => Number(heavy.test(b)) - Number(heavy.test(a)));
      const load = new Map(who.map((one) => [one, 0]));
      const turn = (weight, avoid) => {
        if (!who.length) return null;
        const [name] = [...load].sort(
          (a, b) => a[1] - b[1] || Number(a[0] === avoid) - Number(b[0] === avoid),
        )[0];
        load.set(name, load.get(name) + weight);
        return name;
      };
      const plan = DAYS.map((day) => ({ day, tasks: [] }));
      // Heavy weekly work goes to the weekend first, then every second day.
      const order = [5, 6, 2, 4, 0, 1, 3];
      weekly.forEach((chore, at) => {
        const day = order[at % 7];
        plan[day].tasks.push({ chore, who: turn(heavy.test(chore) ? 2 : 1) });
      });
      daily.forEach((chore) => {
        let last = null;
        for (const day of plan) {
          last = turn(1, last);
          day.tasks.unshift({ chore, who: last });
        }
      });
      const lines = plan.map(
        (one) =>
          `${one.day.slice(0, 3)}: ${one.tasks.map((task) => `${task.chore}${task.who ? ` (${task.who})` : ""}`).join(", ") || "free"}`,
      );
      return {
        ok: true,
        answer: lines.join("; ") + ".",
        plan,
        ...(who.length
          ? { load: Object.fromEntries(load) }
          : { hint: "Name the people and I share it out evenly." }),
      };
    },
  },
  {
    id: "cleaning",
    was: ["hom-cleaning-cadence"],
    gate: /clean(?:ing)? (?:cadence|schedule|plan|routine|rhythm)|safai kab|how often.*clean|safai (?:ka plan|schedule|plan)|सफ़ाई का|सफाई का/,
    run(input, text, raw) {
      const RHYTHM = [
        [
          /kitchen|rasoi|रसोई/,
          "Kitchen",
          "wipe the hob and counter, wash the sink",
          "floor with disinfectant, fridge door, dustbin",
          "inside of the fridge, chimney filter, cabinets",
        ],
        [
          /bath|toilet|washroom|बाथरूम/,
          "Bathroom",
          "wipe the basin dry",
          "toilet, tiles, mirror",
          "descale the shower head, drain, exhaust fan",
        ],
        [
          /bed|sona|बेडरूम/,
          "Bedroom",
          "make the bed, air ten minutes",
          "change sheets, dust, vacuum",
          "turn the mattress, fan blades, under the bed",
        ],
        [
          /living|hall|drawing|बैठक/,
          "Living room",
          "put things back",
          "dust, vacuum, wipe switches",
          "curtains or sofa covers, fan, windows",
        ],
        [
          /balcony|terrace|छत|बालकनी/,
          "Balcony",
          "",
          "sweep, look for standing water (mosquitoes)",
          "wash the floor, clean drains",
        ],
        [
          /office|study|desk/,
          "Work room",
          "clear the desk",
          "keyboard, screen, dust",
          "cables, shelves, old papers out",
        ],
      ];
      const ask = `${text} ${listIn(input, raw).toLowerCase()}`;
      const found = RHYTHM.filter(([re]) => re.test(ask));
      const rows = (found.length ? found : RHYTHM.slice(0, 4)).map(
        ([, room, daily, weekly, monthly]) => ({ room, daily, weekly, monthly }),
      );
      return {
        ok: true,
        answer: `${rows.map((one) => `${one.room}: ${one.daily ? `daily ${one.daily}; ` : ""}weekly ${one.weekly}; monthly ${one.monthly}`).join(". ")}.`,
        rows,
        note: "Never mix bleach with acid or toilet cleaner. RO filter and AC filter every three months; water tank twice a year.",
      };
    },
  },
  {
    id: "envelopes",
    was: ["hom-budget-envelopes"],
    gate: /envelope|split my (?:salary|money|income)|ghar kharch|घर ?खर्च|घर का खर्च|budget (?:split|baant)|50.?30.?20|पैसे बाँट/,
    fields: ["amount"],
    run(input, text, raw) {
      const amount =
        number(input.amount) ??
        amountFor(text, /salary|income|money|month|envelopes?|kamai|ghar kharch|घर ?खर्च/) ??
        amounts(text)[0]?.value ??
        null;
      if (!amount)
        return need(
          "amount",
          "I need the money of the month, for example: envelopes for 60000: rent 18000, food 20%, travel, savings 20%.",
        );
      const rows = items(listIn(input, raw)).map((one) => {
        const pct = rateFor(one);
        const fixed = pct === null ? (amounts(one)[0]?.value ?? null) : null;
        return {
          name:
            one
              .replace(/[\d.,]+\s*(?:%|percent|k|lakh)?/gi, "")
              .replace(/₹|rs\.?/gi, "")
              .trim() || "other",
          amount: pct === null ? fixed : (amount * pct) / 100,
        };
      });
      if (!rows.length)
        return {
          ok: true,
          answer: `${inr(amount)} as a start: needs ${inr(amount * 0.5)}, wants ${inr(amount * 0.3)}, savings ${inr(amount * 0.2)}. Name your envelopes and I split it your way.`,
          rows: [
            { name: "needs", amount: amount * 0.5 },
            { name: "wants", amount: amount * 0.3 },
            { name: "savings", amount: amount * 0.2 },
          ],
          left: 0,
        };
      const named = rows.reduce((sum, row) => sum + (row.amount ?? 0), 0);
      const open = rows.filter((row) => row.amount === null);
      if (named > amount + 0.5)
        return {
          ok: true,
          answer: `Your envelopes need ${inr(named)}, ${inr(named - amount)} more than you have. Cut the largest: ${[...rows].sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0))[0].name}.`,
          rows,
          left: round(amount - named),
        };
      const each = open.length ? (amount - named) / open.length : 0;
      const done = rows.map((row) => ({ name: row.name, amount: round(row.amount ?? each) }));
      const left = round(amount - done.reduce((sum, row) => sum + row.amount, 0));
      return {
        ok: true,
        answer: `${done.map((row) => `${row.name} ${inr(row.amount)}`).join(", ")}${Math.abs(left) >= 1 ? `; ${inr(left)} has no envelope yet, put it into savings` : ""}.`,
        rows: done,
        left,
      };
    },
  },
  {
    id: "packing",
    was: ["hom-packing-list", "trv-pack-climate", "trv-weight-pack"],
    gate: /pack(?:ing)?\b|bag me kya|saman kya le|पैकिंग|क्या ले जाऊँ/,
    fields: ["nights"],
    run(input, text) {
      const nights =
        number(input.nights) ??
        number(/(\d+)\s*(?:nights?|raat|रात)/.exec(text)?.[1]) ??
        (number(/(\d+)\s*days/.exec(text)?.[1]) ? Number(/(\d+)\s*days/.exec(text)[1]) - 1 : null);
      if (nights === null)
        return need(
          "nights",
          "I need how many nights, and the weather, for example: packing list for 5 nights in Manali, cold.",
        );
      const climate = String(input.climate ?? "").toLowerCase() + " " + text;
      const cold = /cold|thand|snow|winter|hill|manali|shimla|leh|ladakh|gulmarg|ठंड|सर्दी/.test(
        climate,
      );
      // The monsoon stands over most of India from June to September; Ladakh stays dry.
      const monsoon =
        /\b(?:june|july|aug(?:ust)?|sept?(?:ember)?|जून|जुलाई|अगस्त|सितंबर)\b|जून|जुलाई|अगस्त|सितंबर/.test(
          climate,
        ) && !/leh|ladakh|spiti|abroad|europe|dubai/.test(climate);
      const wet = monsoon || /rain|baarish|barish|monsoon|wet|बारिश/.test(climate);
      const winter = /\b(?:nov(?:ember)?|dec(?:ember)?|jan(?:uary)?|feb(?:ruary)?)\b/.test(climate);
      const hot =
        /hot|garmi|beach|summer|goa|गर्मी/.test(climate) || (/rajasthan/.test(climate) && !winter);
      const sets = Math.min(7, nights + 1);
      const list = [
        `${sets} sets of underwear and socks${nights + 1 > 7 ? " (wash once a week)" : ""}`,
        `${Math.min(5, Math.ceil((nights + 1) * 0.7))} shirts or tops`,
        `${Math.max(1, Math.min(3, Math.ceil((nights + 1) / 3)))} trousers or skirts`,
        "night clothes",
        "one pair of walking shoes, one pair of slippers",
        ...(cold
          ? [
              "thermal layer (2)",
              "fleece or sweater",
              "warm jacket",
              "cap, gloves, muffler",
              "moisturiser and lip balm",
            ]
          : []),
        ...(hot ? ["sun cream", "hat and sunglasses", "light cotton clothes", "ORS sachets"] : []),
        ...(wet
          ? [
              "rain jacket or umbrella",
              "waterproof bag cover",
              "sandals that dry fast",
              "zip bags for the phone",
            ]
          : []),
        "medicine with the prescription, small first aid kit",
        "charger, power bank (in the cabin bag), cable, plug",
        "ID card, tickets, booking papers, one copy apart",
        "some cash, two cards kept apart",
        "water bottle, snack, tissue",
        ...(/baby|child|bachch|kid|बच्च/.test(climate)
          ? ["child: one extra set a day, wipes, medicine, favourite toy"]
          : []),
        ...(/office|work|business|meeting/.test(climate)
          ? ["laptop and charger, one formal set, visiting cards"]
          : []),
        ...(/abroad|passport|international|flight abroad|videsh/.test(climate)
          ? ["passport (six months valid), visa, insurance paper, travel adapter"]
          : []),
      ];
      return {
        ok: true,
        answer: `For ${nights} ${nights === 1 ? "night" : "nights"}${cold ? ", cold" : ""}${hot ? ", hot" : ""}${wet ? ", rain" : ""}: ${list.join("; ")}.`,
        nights,
        list,
        ...(cold || hot || wet
          ? {}
          : { hint: "Tell me the weather (hot, cold, rain) and I add what is needed." }),
        note: "Domestic economy flights in India usually allow 15 kg checked and 7 kg cabin: the ticket decides.",
      };
    },
  },
  {
    id: "plants",
    was: ["hom-plant-water"],
    gate: /water(?:ing)?.*plants?|plants?.*water|paudh?[eao]|पौध|(?:tulsi|money ?plant|snake plant|gulab|mogra|तुलसी|गुलाब).*(?:paani|pani|water|पानी)/,
    run(input, text, raw) {
      const KNOWN = [
        [/snake|sansevieria|\bzz\b|aloe|cactus|succulent|jade|एलो/, "dry", 14, 21],
        [/money ?plant|pothos|rubber|peepal|areca|palm|monstera|मनी प्लांट/, "average", 5, 10],
        [/tulsi|basil|mint|pudina|coriander|dhania|fern|peace lily|तुलसी|पुदीना|धनिया/, "wet", 1, 3],
        [/rose|gulab|hibiscus|gudhal|jasmine|mogra|गुलाब|मोगरा/, "average", 2, 5],
        [/tomato|chilli|mirch|vegetable|टमाटर|मिर्च/, "wet", 1, 2],
      ];
      const asked = items(listIn(input, raw)).length
        ? items(listIn(input, raw))
        : KNOWN.flatMap(([re]) => re.exec(text)?.[0] ?? []);
      if (!asked.length)
        return need(
          "text",
          "Which plants? For example: water plants: tulsi, money plant, snake plant, or a name with dry, average or wet.",
        );
      const rows = asked.map((name) => {
        const low = name.toLowerCase();
        const kind = /\bdry\b/.test(low)
          ? KNOWN[0]
          : /\bwet\b/.test(low)
            ? KNOWN[2]
            : /\baverage\b/.test(low)
              ? KNOWN[1]
              : KNOWN.find(([re]) => re.test(low));
        return kind
          ? { plant: name, kind: kind[1], summerDays: kind[2], winterDays: kind[3] }
          : { plant: name, kind: "not known to me", check: "water when the top 2 cm are dry" };
      });
      return {
        ok: true,
        answer: `${rows.map((one) => (one.summerDays ? `${one.plant}: every ${one.summerDays === 1 ? "day" : `${one.summerDays} days`} in summer, every ${one.winterDays} in winter` : `${one.plant}: ${one.check}`)).join("; ")}.`,
        rows,
        note: "First the finger: water only when the top 2 cm are dry (cactus: dry all through). In the monsoon much less outside. Yellow soft leaves mean too much.",
      };
    },
  },
  {
    id: "water",
    was: ["hom-water-use"],
    gate: /water use|litres of water|paani kitna|pani kitna|water tank|पानी कितना/,
    fields: ["showers"],
    run(input, text) {
      const count = (name, re) => number(input[name]) ?? number(re.exec(text)?.[1]);
      const rows = [
        ["shower", count("showers", /(\d+)\s*showers?/), 60],
        ["bucket bath", count("buckets", /(\d+)\s*(?:bucket|balti|बाल्टी)/), 20],
        ["washing machine load", count("laundry", /(\d+)\s*(?:laundry|loads?|wash)/), 70],
        ["dish wash", count("dishes", /(\d+)\s*(?:dish|bartan)/), 30],
        ["toilet flush", count("flushes", /(\d+)\s*(?:flush)/), 6],
      ].filter(([, times]) => times);
      const people = count("people", /(\d+)\s*(?:people|persons?|log|लोग)/);
      if (!rows.length && !people)
        return need(
          "people",
          "I need how many people live there, or the counts of a day, for example: water use 4 showers, 1 laundry, 3 dishes.",
        );
      const total = rows.length
        ? rows.reduce((sum, [, times, litres]) => sum + times * litres, 0)
        : people * 135;
      return {
        ok: true,
        answer: `${rows.length ? rows.map(([name, times, litres]) => `${times} x ${name} ${times * litres} l`).join(", ") + ": " : `At the Indian planning norm of 135 litres a head: `}about ${total} litres a day, ${round((total * 30) / 1000)} m³ a month.${rows.some(([name]) => name === "shower") ? " A bucket bath saves about 40 litres each." : ""} A tank for two days: ${Math.ceil((total * 2) / 500) * 500} litres.`,
        litresPerDay: total,
        perMonthCubicMetres: round((total * 30) / 1000),
        tankForTwoDays: Math.ceil((total * 2) / 500) * 500,
      };
    },
  },
  {
    id: "appliances",
    was: ["hom-appliance-life"],
    gate: /how long.*last|life ?span|repair or replace|kitne (?:saal|years) chal|कितने (?:साल|years) चल|(?:fridge|washing|\bac\b|geyser|laptop|\btv\b|phone|mixer|purifier|फ्रिज|एसी|लैपटॉप).*(?:repair|theek kar|naya|new|मरम्मत|नया)/,
    run(input, text) {
      const TABLE = [
        [/fridge|refrigerator|फ्रिज/, "Refrigerator", 10, 15],
        [/washing|washer|वॉशिंग/, "Washing machine", 8, 12],
        [/\bacs?\b|air ?con|एसी/, "Air conditioner", 10, 15],
        [/geyser|water heater|गीज़र|गीजर/, "Geyser", 8, 12],
        [/microwave|oven|माइक्रोवेव/, "Microwave", 7, 10],
        [/mixer|grinder|मिक्सर/, "Mixer grinder", 5, 8],
        [/fan|पंखा/, "Ceiling fan", 10, 15],
        [/inverter battery|battery|बैटरी/, "Inverter battery (lead acid)", 3, 5],
        [/\btv\b|television|टीवी/, "Television", 7, 10],
        [/\bro\b|purifier|आरओ/, "Water purifier", 7, 10],
        [/laptop|लैपटॉप/, "Laptop", 4, 6],
        [/phone|mobile|फ़ोन|फोन/, "Phone", 3, 5],
        [/cooler|कूलर/, "Air cooler", 5, 8],
        [/dishwasher/, "Dishwasher", 8, 12],
      ];
      const ask = `${text} ${String(input.text ?? "").toLowerCase()}`;
      const found = TABLE.filter(([re]) => re.test(ask));
      if (!found.length)
        return need(
          "text",
          `Which appliance? I know: ${TABLE.map(([, name]) => name.toLowerCase()).join(", ")}.`,
        );
      const age = number(input.age) ?? number(/(\d+(?:\.\d+)?)\s*years/.exec(text)?.[1]);
      const taken = new Set();
      const repair = number(input.repair) ?? amountFor(text, /repair|fix|theek/, taken);
      const fresh =
        number(input.newPrice) ?? amountFor(text, /new one|\bnew\b|naya|replace/, taken);
      const [, name, least, most] = found[0];
      const verdict =
        age !== null && repair && fresh
          ? repair / fresh > 0.5 || (age >= least && repair / fresh > 0.3)
            ? "replace"
            : "repair"
          : null;
      return {
        ok: true,
        answer: `${found.map(([, one, a, b]) => `${one}: usually ${a} to ${b} years`).join("; ")}.${verdict ? ` At ${age} years with a repair of ${inr(repair)} against ${inr(fresh)} for a new one: ${verdict} (the line is half the new price, a third once it is old).` : ""}`,
        rows: found.map(([, appliance, from, to]) => ({ appliance, years: [from, to] })),
        ...(verdict ? { verdict, repairShare: round((repair / fresh) * 100) } : {}),
        note: "Usual ranges, no guarantee; hard water and voltage shorten them.",
      };
    },
  },
];

export const run = skillOf(
  PARTS,
  "Tell me what to plan at home: chores, cleaning, envelopes for the month's money, packing, plants, water, or how long an appliance lasts.",
);
export default run;
