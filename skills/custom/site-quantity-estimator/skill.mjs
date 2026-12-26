// FRIDAY · skill: site-quantity-estimator
// Quantities for a small building site from sizes said in a sentence or given as fields. Planning aid: an engineer's
// drawing decides. Runs in the sandbox, offline.
import { amounts, inr, number, rateFor, round } from "./lib/words.mjs";
import { need, skillOf } from "./lib/parts.mjs";

const METRE = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
  metre: 1,
  meter: 1,
  metres: 1,
  meters: 1,
  मीटर: 1,
  ft: 0.3048,
  foot: 0.3048,
  feet: 0.3048,
  "'": 0.3048,
  फुट: 0.3048,
  फीट: 0.3048,
  in: 0.0254,
  inch: 0.0254,
  inches: 0.0254,
  '"': 0.0254,
  इंच: 0.0254,
  yd: 0.9144,
};
const UNIT = "(?:mm|cm|metres?|meters?|m|feet|foot|ft|inches|inch|in|yd|मीटर|फुट|फीट|इंच|'|\")";
// "12x10": the x behind a number is no letter of a word.
const LENGTH = new RegExp(
  `(\\d+(?:\\.\\d+)?)\\s*(${UNIT})?(?:(?=\\s*[x×]\\s*\\d)|(?![\\p{L}\\d.]))`,
  "giu",
);

/** "20 x 10 x 5 inch", "20 ft by 10 ft by 6 inch": sizes in metres. A number without a unit takes the one after it. */
function sizes(text) {
  if (/(?:^|\s)-\s?\d+(?:\.\d+)?\s*(?:x|×|\*|by|[a-z'"]+\s*(?:x|×|\*|by))/i.test(text))
    throw new Error("A size cannot be below zero.");
  const run = new RegExp(
    `\\d+(?:\\.\\d+)?\\s*${UNIT}?(?:\\s*(?:x|×|\\*|by|into|गुणा)\\s*\\d+(?:\\.\\d+)?\\s*${UNIT}?)+`,
    "iu",
  ).exec(text)?.[0];
  if (!run) return [];
  const list = [...run.matchAll(LENGTH)].map((hit) => ({
    value: Number(hit[1]),
    unit: hit[2]?.toLowerCase(),
  }));
  // "12 x 10 ft x 5 inch": the first two are feet; with no unit at all they are metres.
  let after = null;
  for (const one of [...list].reverse()) {
    after = one.unit ?? after;
    one.unit ??= after;
  }
  let before = "m";
  for (const one of list) before = one.unit ??= before;
  return list.map((one) => one.value * METRE[one.unit]);
}
/** One length said for a label, in metres. */
function lengthFor(text, label) {
  const n = `(\\d+(?:\\.\\d+)?)\\s*(${UNIT})(?![\\p{L}\\d])`;
  const hit =
    new RegExp(`(?:${label.source})[^\\d\\n]{0,18}${n}`, "iu").exec(text) ||
    new RegExp(`${n}\\s*(?:ka |ki |of |wide |high )?(?:${label.source})`, "iu").exec(text);
  return hit ? Number(hit[1]) * METRE[hit[2].toLowerCase()] : null;
}
/** The length that stands behind "20 by 15 feet", when it is the only one. */
function lengthLeft(text) {
  const rest = text.replace(
    new RegExp(
      `\\d+(?:\\.\\d+)?\\s*${UNIT}?\\s*(?:x|×|\\*|by|into|गुणा)\\s*\\d+(?:\\.\\d+)?\\s*${UNIT}?`,
      "iu",
    ),
    " ",
  );
  const left = [...rest.matchAll(LENGTH)].filter((hit) => hit[2]);
  return left.length === 1 ? Number(left[0][1]) * METRE[left[0][2].toLowerCase()] : null;
}
const AREA =
  /(\d+(?:\.\d+)?)\s*(sq\.?\s*(?:ft|feet|foot)|square\s*f(?:ee|oo)t|sqft|sft|ft2|ft²|वर्ग फुट|sq\.?\s*(?:m|metres?|meters?)|square\s*met(?:er|re)s?|sqm|m2|m²|वर्ग मीटर)(?![a-z])/iu;
/** An area in square metres, said as one or as two sizes. */
function areaOf(text, given, unit) {
  if (number(given) !== null) return number(given) * (/f/i.test(unit || "") ? 0.09290304 : 1);
  const hit = AREA.exec(text);
  if (hit) return Number(hit[1]) * (/f|फुट/i.test(hit[2]) ? 0.09290304 : 1);
  const [a, b] = sizes(text);
  return a && b ? a * b : null;
}
const wasteOf = (input, text, usual) =>
  number(input.wastePct) ?? rateFor(text, /waste|wastage|extra/) ?? usual;
const NOTE = "Planning aid: the drawing and the engineer decide.";
const f = (value, digits = 2) => Number(value.toFixed(digits)).toLocaleString("en-IN");
const sqft = (area) => area / 0.09290304;
/** Three sizes from fields (in `units`, metres when not said) or from the words. */
function box(input, text) {
  const by = /^(?:ft|feet|foot)/i.test(input.units || "")
    ? 0.3048
    : /^mm/i.test(input.units || "")
      ? 0.001
      : 1;
  const typed = [input.length, input.width, input.depth ?? input.height ?? input.thickness].map(
    number,
  );
  if (typed.every((one) => one > 0)) return typed.map((one) => one * by);
  const said = sizes(text);
  if (said.length >= 3) return said.slice(0, 3);
  let thick = lengthFor(
    text,
    /thick(?:ness)?|deep|depth|height|high|मोटाई|गहराई|मोटी|मोटा|moti|mota/,
  );
  // "slab 20 by 15 feet 5 inch": the one length left over is the thickness.
  if (!thick && said.length === 2) thick = lengthLeft(text);
  const area = AREA.test(text) ? areaOf(text) : null;
  if (said.length === 2 && thick) return [...said, thick];
  if (area && thick) return [area, 1, thick];
  return null;
}

const PARTS = [
  {
    id: "concrete",
    was: ["con-concrete-volume"],
    gate: /concrete|\brcc\b|slab|footing|cement(?!.*(?:plaster|brick))|कंक्रीट|स्लैब|सीमेंट/,
    fields: ["length", "width", "depth"],
    run(input, text) {
      const size = box(input, text);
      if (!size)
        return need(
          ["length", "width", "depth"],
          "I need length, width and thickness, for example: slab 20 x 15 ft, 5 inch thick.",
        );
      const volume = size[0] * size[1] * size[2];
      const waste = wasteOf(input, text, 5);
      const order = volume * (1 + waste / 100);
      // Nominal mixes by volume: dry volume is 1.54 times the wet one, a 50 kg bag holds 0.035 m³.
      const mix = { m10: [1, 3, 6], m15: [1, 2, 4], m20: [1, 1.5, 3] }[
        /\bm\s?(10|15|20)\b/.exec(text)?.[0]?.replace(/\s/g, "") ?? "m20"
      ];
      const dry = order * 1.54;
      const part = dry / (mix[0] + mix[1] + mix[2]);
      return {
        ok: true,
        answer: `${f(volume)} m³ of concrete; order ${f(order)} m³ with ${waste}% waste. Mixed on site as 1:${mix[1]}:${mix[2]}: ${Math.ceil(part / 0.035)} bags of cement, ${f(part * mix[1])} m³ sand, ${f(part * mix[2])} m³ aggregate.`,
        volume: round(volume),
        cubicFeet: round(volume * 35.3147),
        orderVolume: round(order),
        wastePct: waste,
        cementBags: Math.ceil(part / 0.035),
        sand: round(part * mix[1]),
        aggregate: round(part * mix[2]),
        note: `${NOTE} M25 and above need a designed mix.`,
      };
    },
  },
  {
    id: "bricks",
    was: ["con-brick-count"],
    gate: /brick|\beent|\beet\b|\bblocks?\b|masonry|ईंट|ब्लॉक/,
    fields: ["wallArea"],
    run(input, text) {
      let area = number(input.wallArea);
      const said = sizes(text);
      let thick =
        number(input.wallThickness) ??
        lengthFor(text, /thick(?:ness)?|मोटाई|mota/) ??
        (said.length >= 3 ? said[2] : null);
      // "4.5 inch wall 12 x 10 feet": the inches in front of the wall are its thickness.
      thick ??= lengthFor(text, /wall|deewar|diwar|दीवार/);
      if (area === null) area = AREA.test(text) || said.length >= 2 ? areaOf(text) : null;
      if (!area)
        return need(
          "wallArea",
          "I need the wall: length x height, or the area in square feet (for example: bricks for a wall 20 x 10 ft, 9 inch thick).",
        );
      const waste = wasteOf(input, text, 5);
      if (number(input.unitLength) && number(input.unitHeight)) {
        const gap = number(input.mortarGap) ?? 0.01;
        const each = (number(input.unitLength) + gap) * (number(input.unitHeight) + gap);
        const count = Math.ceil((area / each) * (1 + waste / 100) - 1e-9);
        return {
          ok: true,
          answer: `${f(count, 0)} units for ${f(area)} of wall with ${waste}% waste (one layer).`,
          count,
          net: Math.ceil(area / each - 1e-9),
          wastePct: waste,
        };
      }
      thick ??= 0.23;
      const block = /block|ब्लॉक/.test(text);
      const [l, h, w] = block ? [0.6, 0.2, thick] : [0.19, 0.09, 0.09];
      const joint = block ? 0.003 : 0.01;
      // A 9 inch wall is two modular bricks of 90 mm with a joint, a 4.5 inch wall one.
      const layers = block ? 1 : Math.max(1, Math.round(thick / 0.1));
      const net = (area / ((l + joint) * (h + joint))) * layers;
      const count = Math.ceil(net * (1 + waste / 100) - 1e-9);
      const mortar = area * (block ? w : layers * (w + joint)) - net * l * h * (block ? w : w);
      return {
        ok: true,
        answer: `About ${f(count, 0)} ${block ? "blocks of 600 x 200 mm" : "modular bricks (190 x 90 x 90 mm)"} for ${f(area)} m² of wall, ${Math.round(thick * 1000)} mm thick, with ${waste}% waste.`,
        count,
        area: round(area),
        perSquareMetre: round(net / area),
        wastePct: waste,
        ...(block ? {} : { mortar: round(mortar) }),
        note: "Doors and windows are not taken off. Traditional bricks (230 x 110 x 75 mm) need fewer: give the size to use yours.",
      };
    },
  },
  {
    id: "plaster",
    gate: /plaster|प्लास्टर/,
    run(input, text) {
      const area = areaOf(text, input.area, input.units);
      if (!area)
        return need("area", "I need the area to plaster, for example: plaster 800 sq ft, 12 mm.");
      const thick =
        lengthFor(text, /thick(?:ness)?|plaster|coat/) ?? number(input.thickness) ?? 0.012;
      const dry = area * thick * 1.33;
      const mix = Number(/1\s*:\s*(\d)/.exec(text)?.[1] ?? 6);
      return {
        ok: true,
        answer: `${f(area)} m² at ${Math.round(thick * 1000)} mm, mix 1:${mix}: ${Math.ceil(dry / (1 + mix) / 0.035)} bags of cement and ${f((dry * mix) / (1 + mix))} m³ of sand.`,
        area: round(area),
        cementBags: Math.ceil(dry / (1 + mix) / 0.035),
        sand: round((dry * mix) / (1 + mix)),
        note: "33% is added for dry volume and joints.",
      };
    },
  },
  {
    id: "drywall",
    was: ["con-drywall-sheets"],
    gate: /drywall|gypsum|\bpop sheet|false ceiling|plywood|जिप्सम/,
    fields: ["area", "sheetArea"],
    run(input, text) {
      const typed = number(input.area);
      const area = typed ?? areaOf(text);
      if (!area)
        return need(
          "area",
          "I need the area of the wall or ceiling, for example: gypsum sheets for 400 sq ft.",
        );
      const sheet = number(input.sheetArea) ?? (typed ? 2.9728 : 1.2192 * 2.4384);
      const waste = wasteOf(input, text, 10);
      const count = Math.ceil((area * (1 + waste / 100)) / sheet - 1e-9);
      return {
        ok: true,
        answer: `${count} sheets with ${waste}% waste${number(input.sheetArea) ? "" : " (sheets of 4 x 8 ft)"}.`,
        count,
        wastePct: waste,
      };
    },
  },
  {
    id: "excavation",
    was: ["con-excavation-volume"],
    gate: /excavat|digging|trench|khudai|\bpit\b|खुदाई/,
    run(input, text) {
      const size = box(input, text);
      if (!size)
        return need(
          ["length", "width", "depth"],
          "I need length, width and depth of the pit, for example: 10 x 1 x 1.5 m.",
        );
      const volume = size[0] * size[1] * size[2];
      const bulk = number(input.bulkingPct) ?? rateFor(text, /bulk|swell/) ?? 25;
      return {
        ok: true,
        answer: `${f(volume)} m³ to dig; loose it is about ${f(volume * (1 + bulk / 100))} m³ to carry (${bulk}% bulking), ${Math.ceil((volume * (1 + bulk / 100)) / 3)} tractor trolleys of 3 m³.`,
        volume: round(volume),
        looseVolume: round(volume * (1 + bulk / 100)),
        bulkingPct: bulk,
        note: "Deeper than 1.5 m the sides must be sloped or held.",
      };
    },
  },
  {
    id: "formwork",
    was: ["con-formwork-area"],
    gate: /formwork|shuttering|शटरिंग/,
    run(input, text) {
      const size = box(input, text);
      if (!size)
        return need(
          ["length", "width", "height"],
          "I need length, width and height, for example: column 0.3 x 0.45 x 3 m.",
        );
      const [l, w, h] = size;
      const open = Math.max(0, Math.min(4, number(input.openSides) ?? 0));
      const base =
        input.base === true || (input.base === undefined && /slab|beam/.test(text)) ? l * w : 0;
      const sides = [l * h, w * h, l * h, w * h].slice(0, 4 - open).reduce((a, b) => a + b, 0);
      return {
        ok: true,
        answer: `${f(sides + base)} m² of shuttering (${f(sqft(sides + base), 0)} sq ft): sides ${f(sides)} m²${base ? `, underside ${f(base)} m²` : ""}.`,
        area: round(sides + base),
        sides: round(sides),
        base: round(base),
      };
    },
  },
  {
    id: "cut-list",
    was: ["con-lumber-cut-list"],
    gate: /cut ?list|cutting|stock length|lumber|timber cut|kaat/,
    fields: ["stockLength"],
    run(input, text, raw) {
      const stock =
        number(input.stockLength) ??
        number(/stock(?: length)?\D{0,8}(\d+(?:\.\d+)?)/.exec(text)?.[1]);
      const source = String(input.text ?? raw).replace(
        /stock(?: length)?\D{0,8}\d+(?:\.\d+)?/i,
        " ",
      );
      const cuts = [
        ...source.matchAll(
          /(\d+(?:\.\d+)?)\s*(?:mm|cm|m|ft|in)?(?:\s*(?:x|×|\*|nos?\.?)\s*(\d+)(?!\d*\.\d))?/gi,
        ),
      ]
        .flatMap((hit) => Array(Math.min(500, Number(hit[2] ?? 1))).fill(Number(hit[1])))
        .filter((one) => one > 0);
      if (!stock)
        return need(
          "stockLength",
          "I need the length of one stock piece, for example: cut list 900 x 4, 600 x 3 from stock 2400.",
        );
      if (!cuts.length)
        return need("text", "I need the lengths to cut, for example: 900 x 4, 600 x 3.");
      const kerf = number(input.kerf) ?? 0;
      if (cuts.some((cut) => cut > stock))
        return {
          ok: false,
          error: `A cut of ${Math.max(...cuts)} is longer than the stock of ${stock}.`,
        };
      const boards = [];
      for (const cut of cuts.sort((a, b) => b - a)) {
        // Best fit: the piece that leaves the least.
        const fit = boards
          .filter((one) => one.left >= cut - 1e-9)
          .sort((a, b) => a.left - b.left)[0];
        const board = fit ?? { cuts: [], left: stock };
        if (!fit) boards.push(board);
        board.cuts.push(cut);
        board.left = Math.max(0, round(board.left - cut - kerf));
      }
      const used = cuts.reduce((a, b) => a + b, 0);
      return {
        ok: true,
        answer: `${boards.length} pieces of ${stock}; ${f((1 - used / (boards.length * stock)) * 100, 1)}% is left over.`,
        boardCount: boards.length,
        boards,
        stockLength: stock,
      };
    },
  },
  {
    id: "paint",
    was: ["con-paint-coverage"],
    gate: /paint(?!ing by)|\bputty\b|primer|पेंट|पुट्टी/,
    fields: ["coveragePerLitre"],
    run(input, text) {
      const typed = number(input.area);
      // A room is painted on its four walls; the ceiling is told apart.
      const floor = /\broom\b|kamr[ae]|कमरा|कमरे/.test(text) && !AREA.test(text) ? sizes(text) : [];
      const high =
        floor.length >= 2
          ? (floor[2] ?? lengthFor(text, /height|high|unch\w*|oonch\w*|ऊँचाई|ऊंचाई/) ?? 3.05)
          : 0;
      const area = typed ?? (high ? 2 * (floor[0] + floor[1]) * high : areaOf(text));
      if (!area)
        return need("area", "I need the wall area, for example: paint for 1200 sq ft, 2 coats.");
      const coats =
        number(input.coats) ?? number(/(\d)\s*(?:coats?|haath|कोट)/.exec(text)?.[1]) ?? 2;
      // An Indian emulsion covers about 120 to 140 sq ft a litre in one coat.
      const cover = number(input.coveragePerLitre) ?? 12;
      const waste = wasteOf(input, text, 10);
      const litres = ((area * coats) / cover) * (1 + waste / 100);
      return {
        ok: true,
        answer: `${f(litres, 1)} litres of paint for ${f(area)} m², ${coats} coats, ${cover} m² a litre, ${waste}% waste.${high ? ` That is the four walls, ${f(high, 1)} m high, doors and windows not taken off; the ceiling is ${f(floor[0] * floor[1])} m² more.` : ""}`,
        litres: round(litres),
        area: round(area),
        coats,
        coveragePerLitre: cover,
        wastePct: waste,
      };
    },
  },
  {
    id: "steel",
    was: ["con-rebar-takeoff"],
    gate: /rebar|sariya|sariye|\btmt\b|reinforcement|steel (?:bar|weight|for)|\bbars\b|\brods?\b|सरिया/,
    fields: ["bars", "lengthEach"],
    run(input, text) {
      const slab =
        /slab|footing|column|beam|chhat|स्लैब|छत/.test(text) &&
        !/\bbars?\b|\brods?\b|sariy/.test(text);
      if (slab && !input.bars)
        return {
          ok: false,
          error:
            "The steel of a slab, beam or column comes from the bar schedule of the drawing. Give me the bars, their diameter and length, and I weigh them. For a first budget an engineer reckons about 80 kg per cubic metre of slab.",
        };
      const bars =
        // "weight of 16 mm rod, 12 m" is one rod.
        (/(?:weight|wajan|vajan).*\b(?:rod|bar|sariya)\b/.test(text) &&
        !/\d+\s*(?:nos?|bars|rods|pieces)/.test(text)
          ? 1
          : null) ??
        number(input.bars) ??
        number(/(\d+)\s*(?:nos?\.?|bars?|pieces?|rods?|sariye?|सरिया)/.exec(text)?.[1]);
      const long =
        number(input.lengthEach) ??
        [...text.matchAll(/(\d+(?:\.\d+)?)\s*(m|metres?|meters?|ft|feet)(?![a-z])/g)].map(
          (hit) => Number(hit[1]) * METRE[hit[2]],
        )[0] ??
        null;
      const dia = number(input.diameter) ?? number(/(\d{1,2})\s*mm/.exec(text)?.[1]);
      if (!bars || !long)
        return need(
          ["bars", "lengthEach"],
          "I need how many bars and how long each is, for example: 24 bars of 12 mm, 6 m each.",
        );
      const lap = number(input.lapPct) ?? rateFor(text, /lap/) ?? 0;
      const total = bars * long * (1 + lap / 100);
      const kg = dia ? (total * dia * dia) / 162 : null;
      return {
        ok: true,
        answer: `${f(total)} m of bar${lap ? ` with ${lap}% for laps` : ""}${kg ? `, ${f(kg, 1)} kg of ${dia} mm steel (d²/162)` : ""}; ${Math.ceil(total / 12 - 1e-9)} bars of 12 m.`,
        totalLength: round(total),
        ...(kg
          ? { weightKg: round(kg), diameter: dia }
          : { needsFor: "give the diameter in mm for the weight" }),
        lapPct: lap,
      };
    },
  },
  {
    id: "roofing",
    was: ["con-roofing-squares"],
    gate: /roof(?:ing)?|chhat ki sheet|\btin sheet/,
    fields: ["pitchFactor"],
    run(input, text) {
      const typed = number(input.area);
      const area =
        typed ?? (AREA.test(text) ? areaOf(text) : sizes(text).length >= 2 ? areaOf(text) : null);
      if (!area)
        return need(
          "area",
          "I need the plan area of the roof, for example: roofing for 1000 sq ft, slope 20 degrees.",
        );
      const angle = number(/(\d+(?:\.\d+)?)\s*(?:degrees?|°|डिग्री)/.exec(text)?.[1]);
      const factor =
        number(input.pitchFactor) ?? (angle ? 1 / Math.cos((angle * Math.PI) / 180) : 1);
      const waste = wasteOf(input, text, 10);
      const feet = typed
        ? typed * factor * (1 + waste / 100)
        : sqft(area) * factor * (1 + waste / 100);
      return {
        ok: true,
        answer: `${f(feet)} sq ft of covering, that is ${f(feet / 100)} squares of 100 sq ft (slope factor ${f(factor, 3)}, ${waste}% waste).`,
        areaSqFt: round(feet),
        squares: round(feet / 100),
        pitchFactor: round(factor),
        wastePct: waste,
      };
    },
  },
  {
    id: "slope",
    was: ["con-slope-grade"],
    gate: /slope|gradient|\bgrade\b|\bramp\b|ढाल|ढलान/,
    fields: ["rise", "run"],
    run(input, text) {
      const rise = number(input.rise) ?? lengthFor(text, /rise|height|high|drop|उठान/);
      const run = number(input.run) ?? lengthFor(text, /run|length|long|going|लंबाई/);
      const ratio = /1\s*(?:in|:)\s*(\d+(?:\.\d+)?)/.exec(text);
      if (ratio && !(rise && run)) {
        const by = Number(ratio[1]);
        return {
          ok: true,
          answer: `1 in ${by} is ${f(100 / by)}% or ${f((Math.atan(1 / by) * 180) / Math.PI)} degrees${rise ? `; for a rise of ${f(rise)} m the run is ${f(rise * by)} m` : run ? `; over ${f(run)} m it rises ${f(run / by, 3)} m` : ""}.`,
          percent: round(100 / by),
          degrees: round((Math.atan(1 / by) * 180) / Math.PI),
        };
      }
      if (!rise || !run)
        return need(
          ["rise", "run"],
          "I need rise and run, for example: slope for a rise of 0.5 m over a run of 6 m.",
        );
      return {
        ok: true,
        answer: `${f((rise / run) * 100)}%, 1 in ${f(run / rise)}, ${f((Math.atan(rise / run) * 180) / Math.PI)} degrees.${run / rise < 12 && /ramp/.test(text) ? " Too steep for a wheelchair ramp: 1 in 12 at most." : ""}`,
        percent: round((rise / run) * 100),
        ratio: `1:${f(run / rise)}`,
        degrees: round((Math.atan(rise / run) * 180) / Math.PI),
      };
    },
  },
  {
    id: "span",
    was: ["con-span-aid"],
    gate: /\bspan\b|beam depth|joist/,
    fields: ["span"],
    run(input, text) {
      const span = number(input.span) ?? lengthFor(text, /span/);
      let depth = number(input.depth) ?? lengthFor(text, /depth|deep/);
      // "span 6 m depth?" asks for the depth; the span is not both.
      if (
        input.depth === undefined &&
        depth === span &&
        (text.match(/\d+(?:\.\d+)?/g) ?? []).length < 2
      )
        depth = null;
      if (!span) return need("span", "I need the span, for example: span 4 m concrete beam.");
      const steel = /steel|ismb/i.test(`${input.material ?? ""} ${text}`);
      const wood = /timber|wood|lakdi/i.test(`${input.material ?? ""} ${text}`);
      const [least, most, name] = steel
        ? [15, 24, "steel beam"]
        : wood
          ? [12, 20, "timber joist"]
          : input.material
            ? [10, 15, String(input.material)]
            : [10, 15, "concrete beam"];
      const out = {
        ok: true,
        span,
        material: name,
        usualDepth: [round(span / most), round(span / least)],
        note: "A rough share of span to depth, never a design. A structural engineer sizes every beam.",
      };
      return depth
        ? {
            ...out,
            ratio: round(span / depth),
            insideRuleOfThumb: span / depth >= least && span / depth <= most,
            answer: `Span to depth is ${f(span / depth, 1)}; usual for a ${name} is ${least} to ${most}. ${span / depth > most ? "It looks slender: ask the engineer." : "That is in or below the usual range."}`,
          }
        : {
            ...out,
            answer: `For a ${name} over ${f(span)} the depth is usually ${f(span / most, 3)} to ${f(span / least, 3)} (same unit).`,
          };
    },
  },
  {
    id: "stairs",
    was: ["con-stair-rise-run"],
    gate: /stairs?|staircase|risers?|seedhi|sidhi|\bsteps\b|सीढ़ी|सीढ़ियाँ|सीढ़ियां/,
    fields: ["totalRise"],
    run(input, text) {
      const said = lengthFor(
        text,
        /total rise|rise|height|high|floor|unch\w*|oonch\w*|ऊँचाई|ऊंचाई|staircase|stairs?|seedhi/,
      );
      const rise =
        number(input.totalRise) ??
        (said ? said * 1000 : null) ??
        number(/rise\D{0,12}(\d{3,5})\b/.exec(text)?.[1]);
      if (!rise)
        return need(
          "totalRise",
          "I need the total height from floor to floor, for example: stairs for 3 m.",
        );
      const going = number(input.going) ?? (lengthFor(text, /going|tread/) ?? 0.27) * 1000;
      const target = number(input.riserTarget) ?? 165;
      const count = Math.max(2, Math.round(rise / target));
      const riser = rise / count;
      const sum = 2 * riser + going;
      return {
        ok: true,
        answer: `${count} risers of ${f(riser, 1)} mm and ${count - 1} treads of ${f(going, 0)} mm; the flight is ${f(((count - 1) * going) / 1000)} m long. 2R+G is ${f(sum, 0)} mm, ${sum >= 550 && sum <= 700 ? "comfortable (550 to 700)" : "outside 550 to 700: change the tread"}.`,
        risers: count,
        riser: round(riser),
        treads: count - 1,
        going,
        flightLength: (count - 1) * going,
        comfort: round(sum),
        comfortable: sum >= 550 && sum <= 700,
        note: "National Building Code: in homes a riser of at most 190 mm and a tread of at least 250 mm; every riser the same.",
      };
    },
  },
  {
    id: "tiles",
    was: ["con-tile-waste"],
    gate: /tiles?\b|flooring|marble|टाइल/,
    fields: ["tileArea"],
    run(input, text) {
      // Two pairs of sizes: the smaller one is the tile.
      const pairs = [
        ...text.matchAll(
          /(\d+(?:\.\d+)?)\s*(mm|cm|ft|feet|inch|in|m)?\s*(?:x|×|\*|by)\s*(\d+(?:\.\d+)?)\s*(mm|cm|ft|feet|inch|in|m)?(?![a-z\d])/g,
        ),
      ].map((hit) => {
        const unit = hit[4] ?? hit[2] ?? (Number(hit[1]) >= 100 ? "mm" : "ft");
        return {
          said: hit[0],
          size: Number(hit[1]) * METRE[hit[2] ?? unit] * Number(hit[3]) * METRE[unit],
        };
      });
      const tile = [...pairs].sort((x, y) => x.size - y.size)[0];
      const own =
        tile && tile.size < 2 && (pairs.length > 1 || AREA.test(text) || number(input.area))
          ? tile
          : null;
      const area = number(input.area) ?? areaOf(own ? text.replace(own.said, " ") : text);
      const each = number(input.tileArea) ?? own?.size ?? null;
      if (!area)
        return need(
          "area",
          "I need the floor area, for example: tiles for 12 x 10 ft, tile 600 x 600 mm.",
        );
      if (!each) return need("tileArea", "I need the size of one tile, for example: 600 x 600 mm.");
      const waste = wasteOf(input, text, /diagonal|herringbone/.test(text) ? 15 : 10);
      const count = Math.ceil((area / each) * (1 + waste / 100) - 1e-9);
      return {
        ok: true,
        answer: `${count} tiles for ${f(area)}${number(input.area) ? "" : " m²"} with ${waste}% for cuts and breakage.`,
        count,
        net: Math.ceil(area / each - 1e-9),
        wastePct: waste,
        note: "Buy all from one batch and keep a box.",
      };
    },
  },
  {
    id: "waste",
    was: ["con-waste-factor"],
    gate: /waste factor|wastage|gross (?:order|quantity)/,
    fields: ["netQty"],
    run(input, text) {
      const net = number(input.netQty) ?? amounts(text)[0]?.value ?? null;
      const pct = number(input.wastePct) ?? rateFor(text);
      if (!net) return need("netQty", "I need the net quantity.");
      if (pct === null) return need("wastePct", "I need the waste in percent.");
      return {
        ok: true,
        answer: `Order ${f(net * (1 + pct / 100))}${input.label ? ` ${input.label}` : ""}: ${f(net)} net plus ${pct}%.`,
        gross: round(net * (1 + pct / 100)),
        netQty: net,
        wastePct: pct,
      };
    },
  },
  {
    id: "cost",
    was: ["con-cost-rollup"],
    gate: /cost (?:roll|sum|total)|\bboq\b|material cost|cost of (?:these|the) (?:items|material)/,
    run(input, text, raw) {
      const rows = String(input.text ?? raw)
        .split(/\n|;/)
        .flatMap((line) => {
          const hit =
            /^\s*(?:[-*•]|\d+[.)]\s)?\s*(.*?)\s*(\d+(?:[.,]\d+)*)\s*([a-z³²]+\.?)?\s*(?:@|x|×|\*|at|\s)\s*(?:₹|rs\.?)?\s*(\d+(?:[.,]\d+)*)\s*(?:\/\s*\w+)?\s*(.*)$/i.exec(
              line,
            );
          if (!hit) return [];
          const [qty, rate] = [hit[2], hit[4]].map((one) => Number(one.replace(/,/g, "")));
          return [
            {
              item: (hit[1].replace(/^.*:/, "") || hit[5] || "item").trim().slice(0, 60),
              qty,
              unit: hit[3] ?? "",
              rate,
              amount: round(qty * rate),
            },
          ];
        });
      if (!rows.length)
        return need("text", "I need lines like `cement 40 bags @ 380`, one item per line.");
      const total = rows.reduce((sum, row) => sum + row.amount, 0);
      const gst = rateFor(text, /gst|tax/);
      return {
        ok: true,
        answer: `${rows.length} items, ${inr(total)}${gst ? `, with ${gst}% GST ${inr(total * (1 + gst / 100))}` : ""}.`,
        subtotal: round(total),
        ...(gst ? { withGst: round(total * (1 + gst / 100)) } : {}),
        rows,
      };
    },
  },
];

export const run = skillOf(
  PARTS,
  "Say what you are building and the sizes, for example: concrete for a slab 20 x 15 ft, 5 inch thick.",
);
export default run;
