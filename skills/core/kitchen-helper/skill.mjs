// FRIDAY · skill: kitchen-helper
// Scales recipes, turns weights into baker's percentages, plans a week, merges shopping lists, and knows what replaces
// what. Indian kitchen first. Runs in the sandbox, offline.
import { number, plain, round } from "./lib/words.mjs";
import { need, skillOf } from "./lib/parts.mjs";

const FRACTION = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3, "⅛": 0.125 };
const UNITS = {
  kg: ["g", 1000],
  kilo: ["g", 1000],
  g: ["g", 1],
  gm: ["g", 1],
  gms: ["g", 1],
  gram: ["g", 1],
  grams: ["g", 1],
  l: ["ml", 1000],
  litre: ["ml", 1000],
  litres: ["ml", 1000],
  liter: ["ml", 1000],
  ml: ["ml", 1],
  cup: ["cup", 1],
  cups: ["cup", 1],
  katori: ["cup", 0.6],
  tbsp: ["tbsp", 1],
  tablespoon: ["tbsp", 1],
  tablespoons: ["tbsp", 1],
  tsp: ["tsp", 1],
  teaspoon: ["tsp", 1],
  teaspoons: ["tsp", 1],
  chammach: ["tsp", 1],
  pinch: ["pinch", 1],
  piece: ["", 1],
  pieces: ["", 1],
  pcs: ["", 1],
  clove: ["cloves", 1],
  cloves: ["cloves", 1],
  bunch: ["bunch", 1],
  packet: ["packet", 1],
  can: ["can", 1],
  cans: ["can", 1],
  ग्राम: ["g", 1],
  किलो: ["g", 1000],
  लीटर: ["ml", 1000],
  कप: ["cup", 1],
  चम्मच: ["tsp", 1],
};
const NUMBER = "(\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d+(?:\\.\\d+)?\\s*[½¼¾⅓⅔⅛]?|[½¼¾⅓⅔⅛])";
const value = (raw) => {
  const text = raw.trim();
  const mixed = /^(?:(\d+)\s+)?(\d+)\/(\d+)$/.exec(text);
  if (mixed) return Number(mixed[1] ?? 0) + Number(mixed[2]) / Number(mixed[3]);
  const sign = Object.keys(FRACTION).find((one) => text.includes(one));
  return (Number(text.replace(/[½¼¾⅓⅔⅛]/g, "")) || 0) + (sign ? FRACTION[sign] : 0);
};
const DROP = /^(?:of|fresh|chopped|finely|sliced|ripe|large|small|medium|the|ka|ki|ke)\s+/i;
/** Lines like "200 g flour", "2 cups rice", "salt": `[{ qty, unit, item }]`. */
function ingredients(source) {
  return String(source)
    .split(/\n|,|;|\s\+\s|\band\b(?=\s*\d)|\baur\b(?=\s*\d)/)
    .flatMap((raw) => {
      const line = raw.replace(/^\s*(?:[-*•]|\d+[.)]\s)\s*/, "").trim();
      if (!line) return [];
      const hit = new RegExp(`${NUMBER}\\s*([\\p{L}\\p{M}]+)?\\.?\\s*(.*)$`, "iu").exec(line);
      if (!hit) return [{ qty: null, unit: "", item: line.toLowerCase() }];
      const unit = UNITS[(hit[2] ?? "").toLowerCase()];
      let item = `${unit ? "" : `${hit[2] ?? ""} `}${hit[3]}`.trim().toLowerCase();
      // "flour 200 g": the name may stand first.
      if (!item) item = line.slice(0, hit.index).trim().toLowerCase();
      while (DROP.test(item)) item = item.replace(DROP, "");
      return item ? [{ qty: value(hit[1]) * (unit?.[1] ?? 1), unit: unit?.[0] ?? "", item }] : [];
    });
}
const show = (qty, unit) => {
  if (unit === "g" && qty >= 1000) return `${round(qty / 1000)} kg`;
  if (unit === "ml" && qty >= 1000) return `${round(qty / 1000)} l`;
  const near = ["cup", "tbsp", "tsp", "", "cloves", "bunch", "packet", "can", "pinch"].includes(
    unit,
  )
    ? Math.round(qty * 4) / 4 || 0.25
    : qty >= 20
      ? Math.round(qty)
      : round(qty);
  return `${near}${unit ? ` ${unit}` : ""}`;
};
const line = (one) => (one.qty === null ? one.item : `${show(one.qty, one.unit)} ${one.item}`);
/** The words after the colon, or the whole text without the sentence that asks. */
const listIn = (input, raw) =>
  String(input.text ?? (raw.includes(":") ? raw.slice(raw.indexOf(":") + 1) : raw));
const PEOPLE = "(?:people|persons?|servings?|guests?|log|logon|लोग|लोगों)";

const SWAPS = [
  [
    /(?<!garlic[ -]?)\bginger\b(?!-)|\badrak\b|अदरक/,
    "1 tbsp fresh ginger",
    "1/2 tsp dry ginger powder (saunth), or 2 tsp ginger paste; in a dal or a curry it can also be left out",
  ],
  [
    /\bgarlic\b(?!-)|\blehsun\b|\blasun\b|लहसुन/,
    "4 cloves of garlic",
    "1/2 tsp garlic powder, or a pinch of hing in hot oil",
  ],
  [
    /\bonions?\b|\bpya+z\b|\bpyaj\b|प्याज/,
    "1 onion in a gravy",
    "1/2 cup grated cabbage or bottle gourd, or 1 tbsp cashew paste with a pinch of hing",
  ],
  [
    /\blemon\b(?! juice)|\bnimbu\b|नींबू/,
    "1 tbsp lemon juice",
    "1 tsp vinegar, or 1/2 tsp amchur, or 1 tsp tamarind paste",
  ],
  [
    /buttermilk|chaas|छाछ/,
    "1 cup buttermilk",
    "1 cup milk with 1 tbsp lemon juice or vinegar, stand 10 minutes; or 3/4 cup curd with 1/4 cup water",
  ],
  [
    /\beggs?\b|\banda\b|अंडा/,
    "1 egg in baking",
    "1 tbsp ground flax with 3 tbsp water, stand 5 minutes; or 1/4 cup curd; or 1/4 cup mashed banana",
  ],
  [
    /corn ?(?:flour|starch)|कॉर्नफ्लोर/,
    "1 tbsp cornflour",
    "2 tbsp maida or 1 tbsp arrowroot for thickening",
  ],
  [
    /butter|makhan|मक्खन/,
    "100 g butter",
    "80 g ghee with 1 tbsp water, or 80 ml neutral oil; cakes get less airy",
  ],
  [
    /cream|malai|क्रीम/,
    "1 cup cream",
    "3/4 cup milk with 1/4 cup melted butter for cooking (it does not whip); or thick curd or cashew paste in a curry, off the heat",
  ],
  [
    /baking powder/,
    "1 tsp baking powder",
    "1/4 tsp baking soda with 1/2 tsp lemon juice or vinegar, bake at once",
  ],
  [/baking soda|meetha soda/, "1/4 tsp baking soda", "1 tsp baking powder, and leave out the acid"],
  [
    /yogh?urt|curd|dahi|दही/,
    "1 cup curd",
    "1 cup buttermilk (thinner), or 1 cup milk with 1 tbsp lemon juice",
  ],
  [/paneer|पनीर/, "paneer", "firm tofu, pressed; or boiled potato in a curry"],
  [
    /tamarind|imli|इमली/,
    "1 tbsp tamarind paste",
    "1 tbsp lemon juice with 1 tsp jaggery, or 1 tsp amchur",
  ],
  [
    /kasuri|kasoori|fenugreek/,
    "1 tsp kasuri methi",
    "a few celery leaves, or a pinch of ground fenugreek seed",
  ],
  [
    /tomato|tamatar|टमाटर/,
    "2 tomatoes",
    "2 tbsp puree with 1/4 cup water; or curd with a little amchur",
  ],
  [/jaggery|\bgur\b|गुड़/, "1 cup jaggery", "1 cup brown sugar, or 3/4 cup sugar with 1 tbsp honey"],
  [
    /ginger garlic|adrak/,
    "1 tbsp ginger-garlic paste",
    "3 garlic cloves and 2 cm ginger, grated; dry: 1/2 tsp of each powder",
  ],
  [
    /besan|gram flour|बेसन/,
    "besan for binding",
    "roasted chana dal ground fine, or rice flour for crispness",
  ],
  [
    /yeast|khameer/,
    "7 g dry yeast",
    "20 g fresh yeast; or 1 1/2 tsp baking powder for a flat bread without waiting",
  ],
];
const SPICES = [
  [
    /cumin|jeera|जीरा/,
    "Cumin (jeera)",
    "coriander, ajwain, black pepper, chilli",
    "dal tadka, jeera rice, chaas; crackle it in hot oil first",
  ],
  [
    /coriander|dhania|धनिया/,
    "Coriander (dhania)",
    "cumin, turmeric, chilli, fennel",
    "the base of most gravies; twice as much as cumin",
  ],
  [
    /turmeric|haldi|हल्दी/,
    "Turmeric (haldi)",
    "cumin, coriander, black pepper, ginger",
    "half a teaspoon for four; it burns quickly",
  ],
  [
    /cardamom|elaichi|इलायची/,
    "Cardamom (elaichi)",
    "clove, cinnamon, saffron, rose",
    "tea, kheer, biryani; the black one only in savoury dishes",
  ],
  [
    /cinnamon|dalchini|दालचीनी/,
    "Cinnamon (dalchini)",
    "clove, cardamom, bay leaf, orange",
    "biryani, chai, apple",
  ],
  [
    /clove|laung|लौंग/,
    "Clove (laung)",
    "cinnamon, cardamom, black pepper",
    "two or three are enough for four",
  ],
  [
    /mustard|rai\b|sarson|राई|सरसों/,
    "Mustard seed (rai)",
    "curry leaf, urad dal, hing, dried chilli",
    "South Indian tadka, pickles; wait until it pops",
  ],
  [
    /fennel|saunf|सौंफ/,
    "Fennel (saunf)",
    "coriander, ginger powder, chilli",
    "Kashmiri gravies, stuffed bhindi, pickles",
  ],
  [
    /ajwain|carom|अजवाइन/,
    "Ajwain",
    "besan, hing, garlic",
    "pakora, paratha; it helps with heavy food",
  ],
  [
    /hing|asafoetida|हींग/,
    "Hing",
    "cumin, mustard, dal",
    "a pinch in hot ghee; replaces onion and garlic",
  ],
  [
    /methi|fenugreek|मेथी/,
    "Fenugreek (methi)",
    "potato, cumin, cream, tomato",
    "crush kasuri methi between the hands at the end",
  ],
  [
    /chilli|chili|mirch|मिर्च/,
    "Chilli (mirch)",
    "garlic, lime, cumin, coriander",
    "Kashmiri for colour, green for sharpness",
  ],
  [
    /garlic|lahsun|लहसुन/,
    "Garlic (lahsun)",
    "ginger, chilli, cumin, lemon",
    "light brown is sweet, dark brown is bitter",
  ],
  [/basil|tulsi|तुलसी/, "Basil", "tomato, garlic, olive oil, lemon", "add at the end"],
];
const WEIGHTS = {
  chicken: [20, 20, 74],
  mutton: [30, 20, 63],
  lamb: [30, 20, 63],
  turkey: [35, 20, 74],
  fish: [20, 10, 63],
  beef: [35, 20, 63],
  pork: [35, 20, 63],
};

const PARTS = [
  {
    id: "scale",
    was: ["ckn-scale-recipe"],
    gate: /scale|recipe scaler|\d+\s*(?:logo|log|logon|people|लोगों).*\d+\s*(?:logo|log|logon|people|लोगों).*(?:kitn|how much|कितन)|(?:for|se|ke liye)?\s*\d+\s*(?:people|persons?|servings?|guests?|log|logon|लोग|लोगों)?\s*(?:to|se|instead of|ki jagah|से|की जगह)\s*\d+\s*(?:people|persons?|servings?|guests?|log|logon|लोग|लोगों)|double the recipe|half the recipe|recipe.*\d+\s*(?:log|people)/,
    fields: Object.keys({ from: 0, to: 0 }),
    run(input, text, raw) {
      const pair = new RegExp(
        `(\\d+)\\s*${PEOPLE}?\\s*(?:ki |ke |of )?(?:recipe |रेसिपी )?(?:to|se|→|->|से)\\s*(\\d+)\\s*${PEOPLE}?`,
        "iu",
      ).exec(plain(raw));
      const instead = new RegExp(
        `(\\d+)\\s*${PEOPLE}?\\s*(?:instead of|ki jagah nahi)\\s*(\\d+)`,
        "iu",
      ).exec(text);
      const crowds = [...text.matchAll(new RegExp(`(\\d+)\\s*${PEOPLE}`, "giu"))].map((hit) =>
        Number(hit[1]),
      );
      const factor = /double|dugn/.test(text) ? 2 : /\bhalf\b|aadh/.test(text) ? 0.5 : null;
      const from =
        number(input.from) ??
        (factor
          ? 1
          : instead
            ? Number(instead[2])
            : pair
              ? Number(pair[1])
              : crowds.length > 1
                ? crowds[0]
                : null);
      const to =
        number(input.to) ??
        factor ??
        (instead
          ? Number(instead[1])
          : pair
            ? Number(pair[2])
            : crowds.length > 1
              ? crowds[1]
              : null);
      if (!from || !to)
        return need(
          Object.entries({ from, to }).flatMap(([name, value]) => (value ? [] : [name])),
          "I need for how many people the recipe is and for how many you cook, for example: scale from 4 to 10 people: 200 g flour, 2 eggs.",
        );
      const body = listIn(input, raw)
        .replace(pair?.[0] ?? "\u0000", " ")
        .replace(new RegExp(`\\d+\\s*${PEOPLE}`, "giu"), " ")
        .replace(
          /\b(?:for|scale|recipe scaler?|recipe|ke liye|ki|karo|double|half|the|from)\b/gi,
          " ",
        );
      const rows = ingredients(body).filter((one) => one.qty !== null);
      if (!rows.length)
        return need(
          "text",
          `The factor is ${round(to / from)}. Now I need the ingredients with their amounts.`,
        );
      const done = rows.map((one) => ({ ...one, qty: one.qty * (to / from) }));
      return {
        ok: true,
        answer: `For ${to} instead of ${from} (x ${round(to / from)}): ${done.map(line).join(", ")}.`,
        factor: round(to / from),
        items: done.map((one, at) => ({
          item: one.item,
          was: round(rows[at].qty),
          now: round(one.qty),
          unit: one.unit,
        })),
        note: `${to > from ? "Salt, chilli and baking powder: start with three quarters of the scaled amount and taste. " : ""}Cooking time changes with the pot, not with the factor.`,
      };
    },
  },
  {
    id: "split",
    was: ["ckn-yield-split"],
    gate: /split|portion|per person|serves how many|har ek ko/,
    fields: ["servings", "people"],
    run(input, text) {
      const servings =
        number(input.servings) ??
        number(/(\d+(?:\.\d+)?)\s*(?:servings?|portions?|plates?)/.exec(text)?.[1]);
      const people =
        number(input.people) ??
        number(/(\d+)\s*(?:people|persons?|guests?|log|लोग)/.exec(text)?.[1]) ??
        // "split 3 litre dal in 5"
        number(
          /\b(?:in|into|among|between|for)\s+(\d{1,3})\b(?!\s*(?:kg|g|gm|l|litres?|ml|servings?|portions?))/.exec(
            text,
          )?.[1],
        );
      const pot = /(\d+(?:\.\d+)?)\s*(kg|g|gm|l|litres?|ml)\b/.exec(text);
      if (!people || !(servings || pot))
        return need(
          !people ? "people" : "servings",
          "I need how much there is and for how many, for example: split 3 kg biryani for 8 people.",
        );
      const each = (servings ?? Number(pot[1])) / people;
      return {
        ok: true,
        answer: servings
          ? `${round(each)} portions each${each < 1 ? ": not enough for a full portion, add bread, rice or a salad" : each >= 2 ? ": enough for seconds" : ""}.`
          : `${show(each * UNITS[pot[2]][1], UNITS[pot[2]][0])} each.`,
        each: round(each),
        people,
      };
    },
  },
  {
    id: "baker",
    was: ["ckn-baker-ratio"],
    gate: /baker|hydration of|dough/,
    fields: ["flourGrams"],
    run(input, text, raw) {
      const rows = ingredients(listIn(input, raw)).filter((one) => one.qty !== null);
      const flour =
        number(input.flourGrams) ??
        rows
          .filter((one) => /flour|maida|atta|मैदा|आटा/.test(one.item))
          .reduce((sum, one) => sum + one.qty, 0);
      if (!flour)
        return need(
          "flourGrams",
          "I need the weights with the flour among them, for example: baker's percent: flour 500 g, water 325 g, salt 10 g, yeast 5 g.",
        );
      const rest = rows
        .filter((one) => !/flour|maida|atta|मैदा|आटा/.test(one.item))
        .map((one) => ({
          item: one.item,
          grams: round(one.qty),
          percent: round((one.qty / flour) * 100),
        }));
      const water = rest
        .filter((one) => /water|milk|paani|पानी|दूध/.test(one.item))
        .reduce((sum, one) => sum + one.percent, 0);
      return {
        ok: true,
        answer: `Flour ${round(flour)} g is 100%${rest.length ? `; ${rest.map((one) => `${one.item} ${one.percent}%`).join(", ")}` : ""}${water ? `. Hydration ${round(water)}%: ${water < 58 ? "a firm dough" : water <= 70 ? "a soft bread dough" : "a wet, open dough"}` : ""}.`,
        flourGrams: round(flour),
        items: rest,
        ...(water ? { hydration: round(water) } : {}),
      };
    },
  },
  {
    id: "roast-time",
    was: ["ckn-cook-time"],
    gate: /roast|(?:bake|oven).*\d\s*(?:kg|g)\b|safe (?:core )?temp|how long.*(?:cook|bake)|cook(?:ing)? time|kitni der/,
    fields: ["kg"],
    run(input, text) {
      const kg =
        number(input.kg) ??
        (/(\d+(?:\.\d+)?)\s*(?:kg|kilo)/.exec(text)
          ? Number(/(\d+(?:\.\d+)?)\s*(?:kg|kilo)/.exec(text)[1])
          : /(\d+)\s*(?:g|gm|gram)s?\b/.exec(text)
            ? Number(/(\d+)\s*(?:g|gm|gram)s?\b/.exec(text)[1]) / 1000
            : null);
      const kind = Object.keys(WEIGHTS).find((name) =>
        `${input.kind ?? ""} ${text}`.toLowerCase().includes(name),
      );
      if (!kg && /temp/.test(text))
        return {
          ok: true,
          answer: `${kind ? `${kind[0].toUpperCase()}${kind.slice(1)}` : "Poultry and minced meat"}: ${WEIGHTS[kind]?.[2] ?? 74} °C in the thickest part, away from the bone. Reheated food: 74 °C all through.`,
          coreCelsius: WEIGHTS[kind]?.[2] ?? 74,
        };
      if (!kg) return need("kg", "I need the weight, for example: roast time for 1.5 kg chicken.");
      const [per500, extra, core] = WEIGHTS[kind] ?? [20, 20, 74];
      const minutes = Math.round((kg / 0.5) * per500 + extra);
      return {
        ok: true,
        answer: `About ${minutes} minutes at 180 °C for ${kg} kg of ${kind ?? "meat"}, then 10 to 15 minutes of rest. It is done at ${core} °C in the thickest part, not by the clock.`,
        minutes,
        restMinutes: 15,
        coreCelsius: core,
      };
    },
  },
  {
    id: "week",
    was: ["ckn-meal-week", "hom-meal-slots"],
    gate: /meal (?:plan|week|slots?)|week(?:ly)? (?:menu|meals?)|hafte (?:ka|bhar) (?:khana|menu)|हफ़्ते का|हफ्ते का|menu for the week/,
    run(input, text, raw) {
      const days = Math.max(
        1,
        Math.min(14, number(input.days) ?? number(/(\d+)\s*days/.exec(text)?.[1]) ?? 7),
      );
      const dishes = (raw.includes(":") || input.text !== undefined ? listIn(input, raw) : "")
        .split(/\n|,|;/)
        .map((one) => one.trim())
        .filter((one) => one.length > 1);
      if (dishes.length < 2)
        return need(
          "text",
          "I need the dishes you like or have, for example: meal plan: rajma, kadhi, aloo gobi, dal, chole, fish curry.",
        );
      const names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
      const plan = Array.from({ length: days }, (_, at) => {
        const dinner = dishes[at % dishes.length];
        // Yesterday's dinner is today's lunch: cooked once, eaten twice, never older than a day.
        const lunch =
          at === 0
            ? dishes[dishes.length - 1]
            : `${dishes[(at - 1) % dishes.length]} (from last night)`;
        return { day: names[at % 7], lunch, dinner };
      });
      return {
        ok: true,
        answer: `${days} days from ${dishes.length} dishes, each cooked for dinner and eaten again at lunch: ${plan.map((one) => `${one.day.slice(0, 3)} ${one.dinner}`).join(", ")}.`,
        plan,
        cookTimes: days,
        note: "Cool leftovers within two hours, keep them in the fridge, heat them until they steam; rice not longer than a day.",
      };
    },
  },
  {
    id: "shopping",
    was: ["ckn-grocery-merge", "hom-pantry-list"],
    gate: /grocery|shopping list|merge.*(?:recipe|list)|saman ki list|kirana list|किराने|सामान की लिस्ट/,
    run(input, text, raw) {
      const rows = ingredients(
        listIn(input, raw).replace(
          /\b(?:merge|grocery list|shopping list|recipes?|for|from|list)\b/gi,
          " ",
        ),
      ).filter((one) => one.item.length > 1 && !/^(?:recipe|for|serves)/.test(one.item));
      if (rows.length < 2)
        return need("text", "I need the ingredients of the recipes, one per line or with commas.");
      const merged = new Map();
      for (const one of rows) {
        const item = one.item
          .replace(/\bonions\b/, "onion")
          .replace(/\btomatoes\b/, "tomato")
          .replace(/\bpotatoes\b/, "potato")
          .replace(/([a-z]{3,}[^s])s$/, "$1");
        const key = `${item}|${one.unit}`;
        const known = merged.get(key);
        if (known) {
          known.qty =
            known.qty === null && one.qty === null ? null : (known.qty ?? 0) + (one.qty ?? 0);
          known.times += 1;
        } else merged.set(key, { item, unit: one.unit, qty: one.qty, times: 1 });
      }
      const list = [...merged.values()].sort((a, b) => a.item.localeCompare(b.item));
      return {
        ok: true,
        answer: `${list.length} things: ${list.map(line).join(", ")}.`,
        items: list.map((one) => ({ ...one, qty: one.qty === null ? null : round(one.qty) })),
        mergedLines: rows.length,
      };
    },
  },
  {
    id: "swap",
    was: ["ckn-sub-pantry"],
    gate: /substitut|instead of|replace|out of|nahi hai|khatam|ki jagah|की जगह|नहीं है|ख़त्म|खत्म/,
    run(input, text) {
      const ask = `${text} ${String(input.text ?? "").toLowerCase()}`;
      const found = SWAPS.filter(([re]) => re.test(ask));
      if (!found.length)
        return need(
          "text",
          `I know what replaces: ${SWAPS.map(([, name]) => name.replace(/^[\d/]+ (?:cup|tbsp|tsp|g) /, "")).join(", ")}. Which one is missing?`,
        );
      return {
        ok: true,
        answer: found.map(([, name, use]) => `Instead of ${name}: ${use}`).join(". ") + ".",
        rows: found.map(([, needed, use]) => ({ need: needed, use })),
      };
    },
  },
  {
    id: "spices",
    was: ["ckn-spice-pair"],
    gate: /spice|masala|(?:ke|के) (?:saath|sath|साथ) (?:kya|क्या)|goes (?:well )?with|pair(?:s|ing)? with|मसाला|मसाले/,
    run(input, text) {
      const ask = `${text} ${String(input.text ?? "").toLowerCase()}`;
      const found = SPICES.filter(([re]) => re.test(ask));
      if (!found.length)
        return need(
          "text",
          `Name a spice, for example: ${SPICES.slice(0, 6)
            .map(([, name]) => name)
            .join(", ")}.`,
        );
      return {
        ok: true,
        answer:
          found
            .map(
              ([, name, pairs, use]) =>
                `${name} goes with ${pairs}. ${use[0].toUpperCase()}${use.slice(1)}`,
            )
            .join(". ") + ".",
        rows: found.map(([, spice, pairs, use]) => ({ spice, pairs: pairs.split(", "), use })),
      };
    },
  },
  {
    id: "leftovers",
    was: ["ckn-leftover-ideas"],
    gate: /left ?over|bacha hua|bache hue|बचा हुआ|बची हुई/,
    run(input, text) {
      const ask = `${text} ${String(input.text ?? "").toLowerCase()}`;
      const ideas = [
        [
          /rice|chawal|चावल/,
          "rice",
          [
            "fried rice with egg or peas",
            "lemon rice with mustard and curry leaf",
            "curd rice",
            "cutlets with potato",
          ],
        ],
        [
          /roti|chapati|रोटी/,
          "roti",
          [
            "masala roti (chilla style with onion)",
            "roti noodles with vegetables",
            "baked as chips with chaat masala",
            "churma with ghee and jaggery",
          ],
        ],
        [
          /dal|दाल/,
          "dal",
          ["dal paratha: knead it into the dough", "dal dhokli", "thin it to a soup with lemon"],
        ],
        [/chicken|चिकन/, "chicken", ["kathi roll", "fried rice", "sandwich with curd and mint"]],
        [/bread|ब्रेड/, "bread", ["bread upma", "crumbs for cutlets", "shahi toast"]],
        [
          /sabzi|sabji|vegetable|सब्ज़ी|सब्जी/,
          "sabzi",
          ["stuffed paratha", "pav bhaji: mash with tomato and butter", "grilled sandwich"],
        ],
        [/idli|इडली/, "idli", ["idli upma", "fried idli with podi"]],
        [/milk|doodh|दूध/, "milk", ["paneer with lemon", "kheer", "set as curd"]],
        [/paneer|पनीर/, "paneer", ["bhurji", "paratha", "tikka in a pan"]],
      ].filter(([re]) => re.test(ask));
      if (!ideas.length)
        return need(
          "text",
          "What is left over? For example rice, roti, dal, sabzi, chicken, bread, idli, milk.",
        );
      return {
        ok: true,
        answer: `${ideas.map(([, name, list]) => `${name[0].toUpperCase()}${name.slice(1)}: ${list.join("; ")}`).join(". ")}.`,
        ideas: ideas.map(([, from, use]) => ({ from, use })),
        note: "Only what stood in the fridge and smells right; rice not older than a day, everything heated until it steams.",
      };
    },
  },
  {
    id: "prep",
    was: ["ckn-mise-en-place"],
    gate: /mise en place|prep list|what to prepare|pehle kya kaat|taiyari ki list/,
    run(input, text, raw) {
      const steps = listIn(input, raw)
        .split(/\n|(?<=[.!])\s+/)
        .map((one) => one.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, "").trim())
        .filter((one) => one.split(" ").length > 1);
      if (steps.length < 2) return need("text", "I need the steps of the recipe, one per line.");
      const isPrep = (one) =>
        /\b(?:chop|dice|slice|mince|grate|peel|wash|soak|marinate|measure|preheat|grind|whisk|drain|thaw|bhigo|kaat|chheel)/i.test(
          one,
        ) && !/\b(?:fry|boil|simmer|bake|roast|saute|sauté|steam)\b/i.test(one);
      const early = steps.filter((one) => /soak|marinat|thaw|preheat|ferment|bhigo/i.test(one));
      const prep = steps.filter((one) => isPrep(one) && !early.includes(one));
      const cook = steps.filter((one) => !early.includes(one) && !prep.includes(one));
      return {
        ok: true,
        answer: `${early.length ? `Start early: ${early.join(" ")} ` : ""}Before the flame: ${prep.length ? prep.join(" ") : "nothing named"} Then ${cook.length} cooking ${cook.length === 1 ? "step" : "steps in order"}.`,
        early,
        prep,
        cook,
      };
    },
  },
];

export const run = skillOf(
  PARTS,
  "Tell me what you need in the kitchen: scale a recipe, a week's plan, a merged shopping list, what replaces an ingredient, or ideas for leftovers.",
);
export default run;
