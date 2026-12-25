// FRIDAY · tools/knowledge/food-facts · lib/food
//
// Packaged food from Open Food Facts, by the number under the barcode: nutrition per 100 g, ingredients, allergens,
// Nutri-Score, two products side by side, and the products of a category. The check digit is tested before anything is
// asked. Volunteers write the data, so every answer says the pack label wins and never calls a food safe.
const { createNet } = require("../../knowledge/lib/net.cjs");
const { politely, HOUR } = require("../../knowledge/lib/polite.cjs");
const { clean, round } = require("../../knowledge/lib/geo.cjs");

const HOSTS = Object.freeze({
  off: "https://world.openfoodfacts.org",
  search: "https://search.openfoodfacts.org",
});
const PRODUCT_TTL = 24 * HOUR;
const FIELDS = [
  "code",
  "product_name",
  "product_name_en",
  "generic_name",
  "brands",
  "quantity",
  "serving_size",
  "nutriments",
  "nutrition",
  "ingredients_text",
  "ingredients_text_en",
  "allergens_tags",
  "traces_tags",
  "nutriscore_grade",
  "nova_group",
  "additives_tags",
  "labels_tags",
  "categories_tags",
  "last_modified_t",
].join(",");
const SEARCH_FIELDS =
  "code,product_name,product_name_en,brands,quantity,nutriscore_grade,nutriments,categories_tags";
const NOTICE =
  "Volunteers write this data and it can be wrong or old: the label on the pack wins. This is not medical or allergy advice.";
const ATTRIBUTION =
  "Open Food Facts (openfoodfacts.org), database under ODbL, contents under the Database Contents License";

/** The nutrients shown, as the label prints them; `less` is the side usually wanted when two foods are compared. */
const NUTRIENTS = [
  { key: "energy", from: ["energy-kcal"], label: "energy", unit: "kcal", less: true },
  { key: "fat", from: ["fat"], label: "fat", unit: "g", less: true },
  { key: "saturatedFat", from: ["saturated-fat"], label: "saturated fat", unit: "g", less: true },
  { key: "carbohydrates", from: ["carbohydrates"], label: "carbohydrates", unit: "g" },
  { key: "sugars", from: ["sugars"], label: "sugar", unit: "g", less: true },
  { key: "fibre", from: ["fiber"], label: "fibre", unit: "g", less: false },
  { key: "protein", from: ["proteins"], label: "protein", unit: "g", less: false },
  { key: "salt", from: ["salt"], label: "salt", unit: "g", less: true },
];
/** The UK front-of-pack bands per 100 g of food and per 100 ml of drink: [low up to, high above]. */
const BANDS = {
  fat: { food: [3, 17.5], drink: [1.5, 8.75] },
  saturatedFat: { food: [1.5, 5], drink: [0.75, 2.5] },
  sugars: { food: [5, 22.5], drink: [2.5, 11.25] },
  salt: { food: [0.3, 1.5], drink: [0.3, 0.75] },
};

/** What an owner may call an allergen → the tags the database uses and the words an ingredient list would hold. */
const ALLERGENS = {
  gluten: {
    tags: ["gluten"],
    words: [
      "wheat",
      "maida",
      "atta",
      "barley",
      "rye",
      "gluten",
      "semolina",
      "suji",
      "malt",
      "sooji",
      "rava",
      "rawa",
      "dalia",
      "daliya",
      "wheatflour",
      "spelt",
      "triticale",
      "oats",
    ],
  },
  milk: {
    tags: ["milk"],
    words: [
      "milk",
      "butter",
      "cheese",
      "whey",
      "casein",
      "cream",
      "ghee",
      "lactose",
      "curd",
      "paneer",
      "buttermilk",
      "caseinate",
      "caseinates",
      "yogurt",
      "yoghurt",
      "khoya",
      "mawa",
      "makhan",
      "dahi",
      "doodh",
    ],
  },
  egg: { tags: ["eggs"], words: ["egg", "eggs", "albumen", "albumin"] },
  peanut: {
    tags: ["peanuts"],
    words: ["peanut", "peanuts", "groundnut", "groundnuts", "moongfali", "mungfali"],
  },
  nuts: {
    tags: ["nuts"],
    words: [
      "almond",
      "almonds",
      "cashew",
      "cashews",
      "hazelnut",
      "hazelnuts",
      "walnut",
      "walnuts",
      "pistachio",
      "pistachios",
      "nuts",
      "pecan",
      "cashewnut",
      "cashewnuts",
      "kaju",
      "badam",
      "pista",
    ],
  },
  soy: {
    tags: ["soybeans"],
    words: ["soy", "soya", "soybean", "soybeans", "soyabean", "soyabeans", "tofu"],
  },
  sesame: { tags: ["sesame-seeds"], words: ["sesame", "til", "tahini"] },
  mustard: { tags: ["mustard"], words: ["mustard"] },
  fish: { tags: ["fish"], words: ["fish", "anchovy", "anchovies", "tuna", "salmon"] },
  shellfish: {
    tags: ["crustaceans", "molluscs"],
    words: ["prawn", "prawns", "shrimp", "shrimps", "crab", "lobster", "squid", "oyster", "mussel"],
  },
  celery: { tags: ["celery"], words: ["celery"] },
  sulphite: {
    tags: ["sulphur-dioxide-and-sulphites"],
    words: ["sulphite", "sulphites", "sulfite", "sulfites", "metabisulphite", "e220", "e223"],
  },
  lupin: { tags: ["lupin"], words: ["lupin"] },
};
const ALLERGEN_NAMES = {
  wheat: "gluten",
  gehu: "gluten",
  gehun: "gluten",
  maida: "gluten",
  dairy: "milk",
  lactose: "milk",
  doodh: "milk",
  eggs: "egg",
  anda: "egg",
  ande: "egg",
  peanuts: "peanut",
  groundnut: "peanut",
  moongfali: "peanut",
  mungfali: "peanut",
  nut: "nuts",
  "tree nuts": "nuts",
  almond: "nuts",
  almonds: "nuts",
  cashew: "nuts",
  cashews: "nuts",
  hazelnut: "nuts",
  hazelnuts: "nuts",
  walnut: "nuts",
  walnuts: "nuts",
  pistachio: "nuts",
  pistachios: "nuts",
  pista: "nuts",
  akhrot: "nuts",
  badam: "nuts",
  kaju: "nuts",
  soya: "soy",
  soybean: "soy",
  til: "sesame",
  sarson: "mustard",
  machhli: "fish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
  crustaceans: "shellfish",
  sulphites: "sulphite",
  sulfites: "sulphite",
  गेहूं: "gluten",
  ग्लूटेन: "gluten",
  मैदा: "gluten",
  दूध: "milk",
  अंडा: "egg",
  अंडे: "egg",
  मूंगफली: "peanut",
  मूँगफली: "peanut",
  गेहूँ: "gluten",
  सूजी: "gluten",
  पनीर: "milk",
  घी: "milk",
  अखरोट: "nuts",
  पिस्ता: "nuts",
  सोयाबीन: "soy",
  झींगा: "shellfish",
  बादाम: "nuts",
  काजू: "nuts",
  सोया: "soy",
  तिल: "sesame",
  सरसों: "mustard",
  मछली: "fish",
};

/** `{ ok, code }` for a real EAN-8, UPC-A, EAN-13 or GTIN-14, by its check digit. */
function readBarcode(value) {
  const digits = String(value ?? "").replace(/[\s-]+/g, "");
  if (!/^\d+$/.test(digits) || ![8, 12, 13, 14].includes(digits.length))
    return {
      ok: false,
      error: "A food barcode has 8, 12, 13 or 14 digits: type the number printed under the bars.",
    };
  let sum = 0;
  for (let i = digits.length - 2, weight = 3; i >= 0; i -= 1, weight = 4 - weight)
    sum += Number(digits[i]) * weight;
  if ((10 - (sum % 10)) % 10 !== Number(digits[digits.length - 1]))
    return {
      ok: false,
      error: `${digits} is not a valid barcode: one digit is wrong. Check it again.`,
    };
  // A 12-digit UPC is stored with a leading zero, a 14-digit one with it left out.
  const code =
    digits.length === 12
      ? `0${digits}`
      : digits.length === 14 && digits[0] === "0"
        ? digits.slice(1)
        : digits;
  return { ok: true, code };
}

/** "en:tree-nuts" as "tree nuts". */
const tagWords = (tags) =>
  (Array.isArray(tags) ? tags : [])
    .map((tag) =>
      clean(
        String(tag)
          .replace(/^[a-z]{2,3}:/, "")
          .replace(/-/g, " "),
        60,
      ),
    )
    .filter(Boolean);
/** Brands come as one comma text or, from the search service, as a list of "xx:britannia". */
const listText = (value) =>
  clean(
    Array.isArray(value)
      ? value
          .map((name) =>
            String(name)
              .replace(/^[a-z]{2}:/, "")
              .replace(/-/g, " "),
          )
          .map((name) => name.charAt(0).toUpperCase() + name.slice(1))
          .join(", ")
      : value,
    160,
  );
/** "Peanut Butters" as the database's own "peanut-butters"; "" when nothing Latin is left of it. */
const slugOf = (text) =>
  String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);

const wordIn = (text, word) =>
  ` ${String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")} `.includes(` ${word} `);

/** Numbers per 100 g from either answer shape: the flat `nutriments` or the newer `nutrition.aggregated_set`. */
function nutrientsOf(product) {
  const flat =
    product.nutriments && typeof product.nutriments === "object" ? product.nutriments : {};
  const set = product.nutrition?.aggregated_set;
  // The newer shape may be per serving or per 100 ml: only the per-100 ones are comparable.
  const deep =
    set && set.nutrients && (!set.per || /^100/.test(String(set.per))) ? set.nutrients : {};
  const out = {};
  for (const { key, from } of NUTRIENTS) {
    for (const name of from) {
      const raw = flat[`${name}_100g`] ?? deep[name]?.value;
      const n = raw == null || raw === "" ? NaN : Number(raw);
      if (Number.isFinite(n) && n >= 0) {
        out[key] = round(n, key === "energy" ? 0 : key === "salt" ? 2 : 1);
        break;
      }
    }
  }
  return out;
}

function productOf(raw) {
  const per100 = nutrientsOf(raw);
  const drink = (raw.categories_tags || []).includes("en:beverages");
  const levels = {};
  for (const [key, bands] of Object.entries(BANDS)) {
    if (per100[key] == null) continue;
    const [low, high] = bands[drink ? "drink" : "food"];
    levels[key] = per100[key] <= low ? "low" : per100[key] > high ? "high" : "medium";
  }
  const grade = String(raw.nutriscore_grade || "").toLowerCase();
  const changed = Number(raw.last_modified_t);
  return {
    barcode: clean(raw.code, 20),
    name:
      clean(raw.product_name_en || raw.product_name || raw.generic_name, 160) || "Unnamed product",
    brand: listText(raw.brands) || null,
    quantity: clean(raw.quantity, 40) || null,
    serving: clean(raw.serving_size, 60) || null,
    drink,
    per100,
    levels,
    nutriScore: /^[a-e]$/.test(grade) ? grade.toUpperCase() : null,
    novaGroup:
      Number(raw.nova_group) >= 1 && Number(raw.nova_group) <= 4 ? Number(raw.nova_group) : null,
    ingredients: clean(raw.ingredients_text_en || raw.ingredients_text, 1500) || null,
    ingredientsEnglish: Boolean(raw.ingredients_text_en),
    allergens: tagWords(raw.allergens_tags),
    mayContain: tagWords(raw.traces_tags),
    additives: tagWords(raw.additives_tags).map((name) => name.toUpperCase().slice(0, 12)),
    vegetarian: vegetarianOf(raw.labels_tags),
    updated:
      Number.isFinite(changed) && changed > 0
        ? new Date(changed * 1000).toISOString().slice(0, 10)
        : null,
    url: `${HOSTS.off}/product/${encodeURIComponent(clean(raw.code, 20))}`,
  };
}

/** Only what a label says: "vegan", "vegetarian", "not vegetarian", else null (unknown). */
function vegetarianOf(labels) {
  const tags = Array.isArray(labels) ? labels : [];
  if (tags.includes("en:non-vegetarian")) return "not vegetarian";
  if (tags.includes("en:vegan")) return "vegan";
  return tags.includes("en:vegetarian") ? "vegetarian" : null;
}

const titleOf = (p) =>
  p.brand && !p.name.toLowerCase().includes(p.brand.split(",")[0].toLowerCase())
    ? `${p.brand.split(",")[0].trim()} ${p.name}`
    : p.name;

function nutritionText(p) {
  const parts = NUTRIENTS.filter(({ key }) => p.per100[key] != null).map(
    ({ key, label, unit }) =>
      `${label} ${p.per100[key]} ${unit}${p.levels[key] === "high" ? " (high)" : ""}`,
  );
  return parts.length
    ? `Per 100 ${p.drink ? "ml" : "g"}: ${parts.join(", ")}.`
    : "No nutrition numbers are entered.";
}

function create(deps = {}) {
  const net = politely(deps.net || createNet({ ...deps, toolkit: "food-facts" }), deps);
  const hosts = { ...HOSTS, ...(deps.hosts || {}) };
  const old = (...answers) =>
    answers.some((res) => res.stale)
      ? { stale: true, note: "The network is down; this is the last answer I had." }
      : {};

  async function product(barcode) {
    const read = readBarcode(barcode);
    if (!read.ok) return read;
    const res = await net.getJson(
      `${hosts.off}/api/v3/product/${read.code}.json?fields=${FIELDS}`,
      {
        ttlMs: PRODUCT_TTL,
      },
    );
    const missing = {
      ok: false,
      notFound: true,
      barcode: read.code,
      error: `${read.code} is a valid barcode, but nobody has added this product to Open Food Facts yet. Read the pack.`,
    };
    if (!res.ok) return res.status === 404 ? missing : res;
    const raw = res.body && res.body.product;
    if (!raw || typeof raw !== "object" || !Object.keys(raw).length) return missing;
    return { ok: true, raw, product: productOf({ code: read.code, ...raw }), res };
  }

  const wrap = (answers, extra) => ({
    ok: true,
    ...extra,
    cached: answers.every((res) => Boolean(res.cached)),
    ...old(...answers),
    notice: NOTICE,
    attribution: ATTRIBUTION,
  });

  async function byBarcode(input) {
    const got = await product(input.barcode);
    if (!got.ok) return got;
    const p = got.product;
    const bits = [
      `${titleOf(p)}${p.quantity ? `, ${p.quantity}` : ""}.`,
      nutritionText(p),
      p.nutriScore ? `Nutri-Score ${p.nutriScore} (A is best, E is worst).` : "",
      p.novaGroup === 4 ? "Ultra-processed (NOVA 4)." : "",
      p.allergens.length
        ? `Contains: ${p.allergens.join(", ")}.`
        : "No allergen is entered, which does not mean there is none.",
      p.mayContain.length ? `May contain: ${p.mayContain.join(", ")}.` : "",
      "The pack label wins.",
    ];
    return wrap([got.res], { product: p, answer: bits.filter(Boolean).join(" ") });
  }

  async function compare(input) {
    const first = await product(input.first);
    if (!first.ok) return { ...first, error: `First product: ${first.error}` };
    const second = await product(input.second);
    if (!second.ok) return { ...second, error: `Second product: ${second.error}` };
    const [a, b] = [first.product, second.product];
    if (a.barcode === b.barcode) return { ok: false, error: "Both barcodes are the same product." };
    const rows = NUTRIENTS.filter(({ key }) => a.per100[key] != null || b.per100[key] != null).map(
      ({ key, label, unit, less }) => {
        const [x, y] = [a.per100[key] ?? null, b.per100[key] ?? null];
        const better =
          less === undefined || x == null || y == null
            ? null
            : x === y
              ? "same"
              : x < y === less
                ? "first"
                : "second";
        return { nutrient: label, unit, first: x, second: y, better };
      },
    );
    const wins = (side) => rows.filter((row) => row.better === side).map((row) => row.nutrient);
    const names =
      titleOf(a) === titleOf(b)
        ? [`${titleOf(a)} (first)`, `${titleOf(b)} (second)`]
        : [titleOf(a), titleOf(b)];
    const both = rows.filter((row) => row.first != null && row.second != null);
    const better = (name, list) => {
      const less = list.filter((label) => NUTRIENTS.find((n) => n.label === label).less);
      const more = list.filter((label) => !NUTRIENTS.find((n) => n.label === label).less);
      const bits = [
        less.length ? `less ${less.join(", ")}` : "",
        more.length ? `more ${more.join(", ")}` : "",
      ];
      return list.length ? `${name} has ${bits.filter(Boolean).join(" and ")}.` : "";
    };
    return wrap([first.res, second.res], {
      first: a,
      second: b,
      rows,
      answer: [
        both.length
          ? `Per 100 ${a.drink && b.drink ? "ml" : "g"}: ${both.map((row) => `${row.nutrient} ${row.first} against ${row.second} ${row.unit}`).join(", ")} (${names[0]} against ${names[1]}).`
          : `${names[0]} and ${names[1]} have no nutrition number in common to compare.`,
        better(names[0], wins("first")),
        better(names[1], wins("second")),
        a.nutriScore || b.nutriScore
          ? `Nutri-Score: ${a.nutriScore || "not given"} against ${b.nutriScore || "not given"}.`
          : "",
        a.drink !== b.drink
          ? "One is a drink and one is a food, so the numbers per 100 are not like for like."
          : "",
        "The pack labels win.",
      ]
        .filter(Boolean)
        .join(" "),
    });
  }

  async function searchCategory(input) {
    const said = clean(input.category, 80).toLowerCase();
    const country = slugOf(input.country || "india");
    if (!slugOf(said))
      return {
        ok: false,
        error: "Name a kind of food in English, for example biscuits, oats or juices.",
      };
    if (!country) return { ok: false, error: "Name the country in English, or say world." };
    const world = country === "world";
    const limit = Math.max(1, Math.min(20, Math.round(Number(input.limit) || 8)));
    const grade = /^[a-e]$/i.test(String(input.nutriScore || ""))
      ? String(input.nutriScore).toLowerCase()
      : "";

    const closed = (res) => ({
      ok: false,
      ...(res.status ? { status: res.status } : {}),
      error:
        "The search of Open Food Facts is busy or closed right now. Try again later; a barcode lookup may still work.",
    });

    /** The search service of Open Food Facts; its older search answers when the new one does not. */
    async function ask(word, by) {
      const wanted = [
        by === "name" ? word.replace(/-/g, " ") : `categories:"en:${word}"`,
        ...(world ? [] : [`countries:"en:${country}"`]),
        ...(grade ? [`nutriscore_grade:${grade}`] : []),
      ].join(" ");
      const params = new URLSearchParams({
        q: wanted,
        fields: SEARCH_FIELDS,
        page_size: "24",
      });
      // By name the best match comes first, by category the most scanned.
      if (by === "category") params.set("sort_by", "-unique_scans_n");
      const res = await net.getJson(`${hosts.search}/search?${params}`, { ttlMs: PRODUCT_TTL });
      if (res.ok && Array.isArray(res.body && res.body.hits))
        return { ok: true, res, products: res.body.hits, total: Number(res.body.count) || 0 };
      if (res.offline || by === "name") return res.offline ? res : closed(res);
      const older = new URLSearchParams({
        categories_tags: `en:${word}`,
        fields: SEARCH_FIELDS,
        page_size: "24",
        sort_by: "unique_scans_n",
        ...(world ? {} : { countries_tags: `en:${country}` }),
        ...(grade ? { nutrition_grades_tags: grade } : {}),
      });
      const second = await net.getJson(`${hosts.off}/api/v2/search?${older}`, {
        ttlMs: PRODUCT_TTL,
        lane: "search",
      });
      if (second.ok && Array.isArray(second.body && second.body.products))
        return {
          ok: true,
          res: second,
          products: second.body.products,
          total: Number(second.body.count) || 0,
        };
      return closed(second);
    }

    // The database's categories are plural ("biscuits", "peanut butters"); a word that is no category is looked for in
    // the names of the products instead.
    const plural = said.endsWith("s") ? said : `${said}s`.replace(/([^aeiou])ys$/, "$1ies");
    let byName = false;
    let found = await ask(slugOf(plural), "category");
    if (found.ok && !found.products.length) {
      byName = true;
      found = await ask(slugOf(said), "name");
    }
    if (!found.ok) return found;
    const { res } = found;
    const raw = found.products;
    const rows = raw.map(productOf).filter((p) => p.name !== "Unnamed product" || p.brand);
    if (input.sort && input.sort !== "popular") {
      const key = {
        least_sugar: "sugars",
        least_salt: "salt",
        least_energy: "energy",
        most_protein: "protein",
      }[input.sort];
      const sign = input.sort === "most_protein" ? -1 : 1;
      if (key)
        rows.sort(
          (a, b) =>
            Number(a.per100[key] == null) - Number(b.per100[key] == null) ||
            sign * ((a.per100[key] ?? 0) - (b.per100[key] ?? 0)),
        );
    }
    const total = found.total || rows.length;
    const shown = rows.slice(0, limit).map((p) => ({
      barcode: p.barcode,
      name: p.name,
      brand: p.brand,
      quantity: p.quantity,
      nutriScore: p.nutriScore,
      per100: p.per100,
      url: p.url,
    }));
    const place = world
      ? ""
      : ` sold in ${country.replace(/-/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase())}`;
    const sorted = {
      least_sugar: "least sugar first",
      least_salt: "least salt first",
      least_energy: "fewest calories first",
      most_protein: "most protein first",
    }[input.sort];
    return wrap([res], {
      category: byName ? said : plural,
      matched: byName ? "name" : "category",
      country: world ? "world" : country,
      ...(grade ? { nutriScore: grade.toUpperCase() } : {}),
      total,
      products: shown,
      answer: shown.length
        ? `Open Food Facts has ${total} ${byName ? `products named like "${said}"` : plural}${place}${grade ? ` with Nutri-Score ${grade.toUpperCase()}` : ""}. ` +
          `${sorted ? `Of the ${rows.length} ${byName ? "best matches" : "most scanned"}, ${sorted}` : byName ? "Best matches" : "Most scanned"}: ` +
          shown
            .slice(0, 5)
            .map((p) => {
              const sugar = p.per100.sugars == null ? "" : `, sugar ${p.per100.sugars} g`;
              const protein =
                input.sort === "most_protein" && p.per100.protein != null
                  ? `, protein ${p.per100.protein} g`
                  : "";
              const salt =
                input.sort === "least_salt" && p.per100.salt != null
                  ? `, salt ${p.per100.salt} g`
                  : "";
              const energy =
                input.sort === "least_energy" && p.per100.energy != null
                  ? `, ${p.per100.energy} kcal`
                  : "";
              return `${titleOf(p)}${p.nutriScore ? ` (Nutri-Score ${p.nutriScore})` : ""}${sugar}${protein}${salt}${energy}`;
            })
            .join("; ") +
          "."
        : `Open Food Facts has nothing for "${said}"${place}${grade ? ` with Nutri-Score ${grade.toUpperCase()}` : ""}. Use an English food word such as biscuits, noodles or juices${world ? "" : ", or ask for the whole world"}.`,
    });
  }

  async function allergens(input) {
    const asked = clean(input.avoid, 300)
      .toLowerCase()
      .split(/\s*[,;/]\s*|\s+(?:and|or|aur|ya|और|या)\s+/)
      .map((word) => word.trim())
      .filter(Boolean)
      .slice(0, 12);
    const got = await product(input.barcode);
    if (!got.ok) return got;
    const p = got.product;
    // The answer shows the start of the list; an allergen may stand at its end.
    const allIngredients = clean(got.raw.ingredients_text_en || got.raw.ingredients_text, 50_000);
    const listed = new Set(p.allergens.map((name) => name.replace(/ /g, "-")));
    const traces = new Set(p.mayContain.map((name) => name.replace(/ /g, "-")));
    const checks = asked.map((word) => {
      const name = ALLERGENS[word] ? word : ALLERGEN_NAMES[word] || null;
      // A word of the owner's own is looked for in both numbers: "coconut" is in "coconuts".
      const one = word.replace(/s$/, "");
      const rule = name
        ? ALLERGENS[name]
        : { tags: [one, `${one}s`].map((tag) => tag.replace(/ /g, "-")), words: [one, `${one}s`] };
      const hit = rule.tags.some((tag) => listed.has(tag));
      const trace = rule.tags.some((tag) => traces.has(tag));
      const inText = rule.words.find((entry) => wordIn(allIngredients, entry)) || null;
      // An unknown word in another script cannot stand in an English list, so not finding it proves nothing.
      const readable = Boolean(name) || !/[^\p{Script=Latin}\p{N}\p{P}\s]/u.test(word);
      return {
        asked: word,
        result:
          hit || inText
            ? "contains"
            : trace
              ? "may contain"
              : readable && ((p.ingredients && p.ingredientsEnglish) || (name && listed.size))
                ? "not listed"
                : "unknown",
        ...(!hit && inText ? { foundInIngredients: inText } : {}),
      };
    });
    const of = (result) => checks.filter((row) => row.result === result).map((row) => row.asked);
    const line = [
      of("contains").length ? `It lists ${of("contains").join(", ")}: avoid it.` : "",
      of("may contain").length ? `It may contain ${of("may contain").join(", ")}.` : "",
      of("not listed").length
        ? `Not listed: ${of("not listed").join(", ")}. That does not prove it is free of it.`
        : "",
      of("unknown").length
        ? `I cannot say about ${of("unknown").join(", ")}: ${of("unknown").some((word) => /[^\p{Script=Latin}\p{N}\p{P}\s]/u.test(word)) ? "I do not know that word (try it in English), or " : ""}nothing readable is entered for it.`
        : "",
    ].filter(Boolean);
    return wrap([got.res], {
      product: { barcode: p.barcode, name: p.name, brand: p.brand, url: p.url, updated: p.updated },
      allergens: p.allergens,
      mayContain: p.mayContain,
      ingredients: p.ingredients,
      ...(checks.length ? { checks } : {}),
      answer:
        `${titleOf(p)}. ` +
        (p.allergens.length
          ? `Allergens entered: ${p.allergens.join(", ")}.`
          : "No allergen is entered, which does not mean there is none.") +
        (p.mayContain.length ? ` May contain: ${p.mayContain.join(", ")}.` : "") +
        (line.length ? ` ${line.join(" ")}` : "") +
        " With an allergy, trust only the label on the pack.",
    });
  }

  return { by_barcode: byBarcode, compare, search_category: searchCategory, allergens };
}

module.exports = { create, HOSTS, readBarcode, productOf };
