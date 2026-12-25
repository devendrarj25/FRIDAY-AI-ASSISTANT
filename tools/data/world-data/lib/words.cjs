// FRIDAY · tools/data/world-data · lib/words
//
// From the words people use to the World Bank's codes: the common figures by their everyday names (English, Hinglish and
// Hindi), and countries by their name in English or Hindi, their ISO code or a nickname. Country names come from the
// runtime's own language data, so this needs no list and no network.

/** [code, short name, how to write a value, everyday names]. */
const INDICATORS = [
  ["NY.GDP.MKTP.CD", "GDP", "money", "gdp|economy|economy size|arthvyavastha|जीडीपी|अर्थव्यवस्था"],
  [
    "NY.GDP.MKTP.KD.ZG",
    "GDP growth",
    "percent",
    "gdp growth|economic growth|growth rate|growth|जीडीपी ग्रोथ|विकास दर|vikas dar",
  ],
  [
    "NY.GDP.PCAP.CD",
    "GDP per person",
    "money",
    "gdp per capita|gdp per person|per capita income|per capita gdp|income per person|prati vyakti aay|प्रति व्यक्ति आय|प्रति व्यक्ति जीडीपी",
  ],
  ["NY.GDP.PCAP.PP.CD", "GDP per person (PPP)", "money", "gdp per capita ppp|ppp per capita"],
  ["NY.GDP.MKTP.PP.CD", "GDP (PPP)", "money", "gdp ppp|ppp gdp"],
  ["SP.POP.TOTL", "Population", "count", "population|people|abadi|aabadi|jansankhya|आबादी|जनसंख्या"],
  ["SP.POP.GROW", "Population growth", "percent", "population growth|जनसंख्या वृद्धि"],
  ["EN.POP.DNST", "People per sq km", "plain", "population density|density|जनसंख्या घनत्व"],
  [
    "FP.CPI.TOTL.ZG",
    "Inflation",
    "percent",
    "inflation|inflation rate|mehngai|mehangai|mahangai|महंगाई|मुद्रास्फीति",
  ],
  [
    "SL.UEM.TOTL.ZS",
    "Unemployment",
    "percent",
    "unemployment|unemployment rate|berozgari|berojgari|बेरोजगारी|बेरोज़गारी",
  ],
  ["SL.UEM.1524.ZS", "Youth unemployment", "percent", "youth unemployment"],
  [
    "SP.DYN.LE00.IN",
    "Life expectancy",
    "years",
    "life expectancy|lifespan|ausat umar|ausat umra|औसत उम्र|औसत आयु|जीवन प्रत्याशा",
  ],
  [
    "SE.ADT.LITR.ZS",
    "Adult literacy",
    "percent",
    "literacy|literacy rate|adult literacy|saksharta|साक्षरता",
  ],
  [
    "IT.NET.USER.ZS",
    "People online",
    "percent",
    "internet users|internet use|people online|internet|इंटरनेट",
  ],
  [
    "IT.CEL.SETS.P2",
    "Mobile subscriptions per 100 people",
    "plain",
    "mobile subscriptions|mobile phones",
  ],
  [
    "SP.DYN.TFRT.IN",
    "Births per woman",
    "plain",
    "fertility|fertility rate|births per woman|प्रजनन दर",
  ],
  [
    "SP.DYN.IMRT.IN",
    "Infant deaths per 1,000 births",
    "plain",
    "infant mortality|infant mortality rate|shishu mrityu dar|शिशु मृत्यु दर",
  ],
  ["SP.DYN.CBRT.IN", "Births per 1,000 people", "plain", "birth rate|janm dar|जन्म दर"],
  ["SP.DYN.CDRT.IN", "Deaths per 1,000 people", "plain", "death rate|mrityu dar|मृत्यु दर"],
  [
    "SP.URB.TOTL.IN.ZS",
    "People in cities",
    "percent",
    "urban population|urbanisation|urbanization|people in cities",
  ],
  [
    "SP.POP.65UP.TO.ZS",
    "People of 65 and over",
    "percent",
    "old people|elderly population|people over 65",
  ],
  [
    "EG.ELC.ACCS.ZS",
    "People with electricity",
    "percent",
    "electricity access|access to electricity",
  ],
  [
    "EG.USE.ELEC.KH.PC",
    "Electricity use per person (kWh)",
    "plain",
    "electricity use|electricity consumption|power consumption",
  ],
  ["EG.FEC.RNEW.ZS", "Renewable energy", "percent", "renewable energy|renewables"],
  [
    "EN.GHG.CO2.MT.CE.AR5",
    "CO2 emissions (million tonnes)",
    "plain",
    "co2|co2 emissions|carbon emissions|carbon dioxide",
  ],
  [
    "EN.GHG.CO2.PC.CE.AR5",
    "CO2 emissions per person (tonnes)",
    "plain",
    "co2 per capita|co2 per person|carbon emissions per person",
  ],
  ["AG.SRF.TOTL.K2", "Area (sq km)", "plain", "area|size|surface area|kshetrafal|क्षेत्रफल"],
  ["AG.LND.FRST.ZS", "Forest cover", "percent", "forest|forest area|forest cover|वन क्षेत्र"],
  [
    "SI.POV.DDAY",
    "People in extreme poverty",
    "percent",
    "poverty|poverty rate|extreme poverty|garibi|गरीबी",
  ],
  ["SI.POV.GINI", "Gini index", "plain", "gini|gini index|inequality|income inequality"],
  ["NE.EXP.GNFS.CD", "Exports", "money", "exports|export|niryat|निर्यात"],
  ["NE.IMP.GNFS.CD", "Imports", "money", "imports|import|aayat|आयात"],
  [
    "BX.KLT.DINV.CD.WD",
    "Foreign direct investment",
    "money",
    "fdi|foreign investment|foreign direct investment",
  ],
  ["BX.TRF.PWKR.CD.DT", "Remittances received", "money", "remittances|money sent home"],
  [
    "GC.DOD.TOTL.GD.ZS",
    "Central government debt (% of GDP)",
    "percent",
    "government debt|debt|national debt|debt to gdp",
  ],
  [
    "FI.RES.TOTL.CD",
    "Foreign reserves",
    "money",
    "forex reserves|foreign reserves|foreign exchange reserves|reserves",
  ],
  [
    "MS.MIL.XPND.GD.ZS",
    "Military spending (% of GDP)",
    "percent",
    "military spending|defence spending|defense spending|defence budget",
  ],
  [
    "SH.XPD.CHEX.GD.ZS",
    "Health spending (% of GDP)",
    "percent",
    "health spending|health expenditure",
  ],
  [
    "SE.XPD.TOTL.GD.ZS",
    "Education spending (% of GDP)",
    "percent",
    "education spending|education expenditure",
  ],
  ["ST.INT.ARVL", "Tourists arriving", "count", "tourists|tourism|tourist arrivals"],
  ["NV.AGR.TOTL.ZS", "Farming's share of GDP", "percent", "agriculture|farming|kheti|कृषि"],
  ["NV.IND.TOTL.ZS", "Industry's share of GDP", "percent", "industry|industrial output"],
].map(([code, name, kind, said]) => ({ code, name, kind, said: said.split("|") }));

const tidy = (text) =>
  String(text == null ? "" : text)
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}.]+/gu, " ")
    .replace(
      /\b(?:the|of|rate of|current|latest|total|annual|yearly|kitn[aie]|ki|ka|ke|के|की|का)\b/giu,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();

const CODE = /^[A-Z][A-Z0-9]{1,3}(?:\.[A-Z0-9]{2,6}){1,5}$/;

/** How a value of an indicator found by name alone is written. */
function kindOf(name) {
  if (/\(\s*(?:annual )?%|% of|%\)/i.test(name)) return "percent";
  if (/US\$|international \$/.test(name)) return "money";
  return "plain";
}

/** The indicator of an everyday name or a code from the table, or null. */
function knownIndicator(words) {
  const code = String(words || "")
    .trim()
    .toUpperCase();
  const byCode = INDICATORS.find((row) => row.code === code);
  if (byCode) return byCode;
  const text = tidy(words);
  if (!text) return null;
  return INDICATORS.find((row) => row.said.some((name) => tidy(name) === text)) || null;
}

/** Table rows that share a word with the text, best first. */
function nearIndicators(words) {
  const wanted = tidy(words).split(" ").filter(Boolean);
  return INDICATORS.map((row) => {
    const have = tidy(`${row.name} ${row.said.join(" ")}`).split(" ");
    return { row, hits: wanted.filter((word) => have.includes(word)).length };
  })
    .filter(({ hits }) => hits > 0 && hits === wanted.length)
    .map(({ row }) => row);
}

/* ------------------------------------------------------------ countries */

const GROUPS = {
  "1W": "world|whole world|duniya|दुनिया|विश्व",
  "8S": "south asia|दक्षिण एशिया",
  EU: "european union|eu|europe union|यूरोपीय संघ",
  XC: "euro area|eurozone",
  OE: "oecd",
  ZG: "sub saharan africa",
  Z4: "east asia|east asia and pacific",
  ZJ: "latin america|latin america and caribbean",
  "1A": "arab world",
  XD: "high income|rich countries",
  XP: "middle income",
  XM: "low income|poor countries",
};
const NICKNAMES = {
  US: "usa|america|united states of america|amrika|अमेरिका|अमरीका",
  GB: "uk|britain|great britain|england|ब्रिटेन|इंग्लैंड",
  IN: "bharat|hindustan|हिंदुस्तान|इंडिया",
  AE: "uae|emirates|दुबई|यूएई",
  RU: "russian federation|roos|रूस",
  CN: "cheen|chin|चाइना",
  JP: "jaapan",
  KR: "south korea|korea|दक्षिण कोरिया",
  KP: "north korea",
  CZ: "czech republic",
  TR: "turkey|तुर्की",
  CD: "dr congo|congo kinshasa",
  CG: "congo|congo brazzaville",
  CI: "ivory coast|cote d ivoire",
  VN: "viet nam",
  LA: "laos",
  SY: "syria",
  IR: "iran",
  BO: "bolivia",
  VE: "venezuela",
  TZ: "tanzania",
  MD: "moldova",
  MM: "burma",
  HK: "hong kong|हांगकांग",
  MO: "macao|macau",
  PS: "palestine|west bank and gaza",
  VA: "vatican",
  CV: "cape verde",
  SZ: "swaziland",
  MK: "macedonia",
};

const place = (text) =>
  String(text == null ? "" : text)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .replace(/^the /, "")
    .trim();

let book = null;
/** Every way to name a country, to its two-letter code. */
function countryBook() {
  if (book) return book;
  book = new Map();
  const add = (name, code) => {
    const key = place(name);
    if (key && !book.has(key)) book.set(key, code);
  };
  for (const table of [NICKNAMES, GROUPS])
    for (const [code, names] of Object.entries(table))
      for (const name of names.split("|")) add(name, code);
  const names = ["en", "hi"].map(
    (language) => new Intl.DisplayNames([language], { type: "region" }),
  );
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (const a of letters)
    for (const b of letters) {
      const code = a + b;
      // An old code (DD, SU) is a country's former name, not a second country.
      if (new Intl.Locale(`und-${code}`).region !== code) continue;
      for (const list of names) {
        const name = list.of(code);
        if (name && name !== code) add(name, code);
      }
    }
  return book;
}

/** The World Bank's code for a country as people name it, or null. */
function countryCode(words) {
  const text = String(words == null ? "" : words).trim();
  const known = countryBook().get(place(text));
  if (known) return known;
  // "IN" and "IND" are codes when written as codes.
  if (/^[A-Z]{2,3}$/.test(text)) {
    if (text.length === 3 || [...countryBook().values()].includes(text)) return text;
  }
  return null;
}

module.exports = {
  INDICATORS,
  CODE,
  kindOf,
  knownIndicator,
  nearIndicators,
  countryCode,
  tidy,
};
