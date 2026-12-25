// FRIDAY · tools/data/crypto-prices · lib/crypto-prices
//
// CoinPaprika's free plan (personal use, no key): 20,000 calls a month and about 60 an hour, daily history of one year.
// Prices are kept for a minute and every answer carries the time of its price. The free history is in dollars only; the
// rupee history uses each day's reference rate from the maths toolkit. Coin names are text from outside: data only.
const { createNet } = require("../../../knowledge/knowledge/lib/net.cjs");
const {
  politely,
  createGate,
  MINUTE,
  HOUR,
  SECOND,
} = require("../../../knowledge/knowledge/lib/polite.cjs");
const { createRates } = require("../../../math/math-units/lib/rates.cjs");
const {
  today,
  addDays,
  daysBetween,
  readSpan,
  thin,
} = require("../../../math/math-units/lib/days.cjs");

const API = "https://api.coinpaprika.com/v1";
const HOST = new URL(API).host;
/** One line of requests to this service for the whole app, below its hourly limit. */
const GATE = createGate({ limits: { [HOST]: { gapMs: SECOND / 2, budget: [55, HOUR] } } });
const NOTE = "Not financial advice.";
const FREE_DAYS = 364;
const POINTS = 40;
/** The coins people name, so a price needs no search: the id, and what they call it. */
const COINS = [
  ["btc-bitcoin", "btc bitcoin बिटकॉइन बिटकॉयन"],
  ["eth-ethereum", "eth ethereum ether एथेरियम इथेरियम"],
  ["usdt-tether", "usdt tether टेदर"],
  ["usdc-usd-coin", "usdc"],
  ["bnb-binance-coin", "bnb"],
  ["xrp-xrp", "xrp ripple रिपल"],
  ["sol-solana", "sol solana सोलाना"],
  ["trx-tron", "trx tron ट्रॉन"],
  ["doge-dogecoin", "doge dogecoin डॉजकॉइन डोजकॉइन"],
  ["ada-cardano", "ada cardano कार्डानो"],
  ["link-chainlink", "link chainlink"],
  ["ltc-litecoin", "ltc litecoin लाइटकॉइन"],
  ["bch-bitcoin-cash", "bch"],
  ["xlm-stellar", "xlm stellar"],
  ["dot-polkadot", "dot polkadot"],
  ["avax-avalanche", "avax avalanche"],
  ["shib-shiba-inu", "shib shiba shiba-inu"],
  ["xmr-monero", "xmr monero"],
].map(([id, words]) => [id, words.split(" ").map((word) => word.replace("-", " "))]);

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const clean = (text, most = 80) =>
  String(text == null ? "" : text)
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, most);
const place = (name) => name.toLowerCase().replaceAll("-", " ");
const digits = (n) => (Math.abs(n) >= 1000 ? 0 : Math.abs(n) >= 1 ? 2 : 0);
const plain = (n) =>
  Math.abs(n) >= 1 || n === 0 ? Number(n.toFixed(2)) : Number(n.toPrecision(4));
const show = (n, currency) => {
  const sign = currency === "usd" ? "$" : "₹";
  const locale = currency === "usd" ? "en-US" : "en-IN";
  const text =
    Math.abs(n) >= 1 || n === 0
      ? n.toLocaleString(locale, {
          minimumFractionDigits: digits(n),
          maximumFractionDigits: digits(n),
        })
      : n.toLocaleString(locale, { maximumSignificantDigits: 4, maximumFractionDigits: 20 });
  return `${sign}${text}`;
};
/** "eth-ethereum" as "Ethereum (ETH)", for an answer that carries only the id. */
function nameOf(id) {
  const [symbol, ...rest] = id.split("-");
  const name = rest.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
  return !name || name.toLowerCase() === symbol
    ? symbol.toUpperCase()
    : `${name} (${symbol.toUpperCase()})`;
}
const signed = (n) => `${n > 0 ? "+" : ""}${n}%`;
const round2 = (n) => Math.round(n * 100) / 100;

function create(deps = {}) {
  const now = deps.now || Date.now;
  const raw = createNet({ ...deps, toolkit: "crypto-prices" });
  const net = politely(raw, { gate: GATE, ...deps });
  const rates = createRates(raw, deps);

  async function ask(path, options) {
    const res = await net.getJson(`${API}${path}`, options);
    if (res.ok || !(res.status === 402 || res.status === 429)) return res;
    return fail(
      "CoinPaprika's free limit is reached for now (it allows about 60 requests an hour). Try again in an hour.",
      { rateLimited: true },
    );
  }

  async function find(words) {
    const res = await ask(`/search/?q=${encodeURIComponent(words)}&c=currencies&limit=25`, {
      ttlMs: 24 * HOUR,
    });
    if (!res.ok) return res;
    const list = res.body && Array.isArray(res.body.currencies) ? res.body.currencies : [];
    const coins = list
      .filter(
        (coin) => coin && /^[a-z0-9-]{3,120}$/i.test(String(coin.id)) && coin.is_active !== false,
      )
      .map((coin) => ({
        id: String(coin.id),
        name: clean(coin.name),
        symbol: clean(coin.symbol, 20),
        rank: Number(coin.rank) > 0 ? Number(coin.rank) : null,
        type: coin.type === "token" ? "token" : "coin",
      }))
      .sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9));
    return { ok: true, coins, ...(res.stale ? { stale: true } : {}) };
  }

  /** The coin meant: a known name, an id, or the best ranked coin with exactly that symbol or name. */
  async function resolve(words) {
    const text = clean(words).toLowerCase();
    const bare = text.replace(/\s*(?:coins?|crypto|कॉइन)$/iu, "").trim() || text;
    if (!bare) return { answer: fail("Say which coin, like bitcoin or ETH.") };
    const known = COINS.find(([id, names]) =>
      [text, bare].some((name) => id === name || names.includes(name.replaceAll("-", " "))),
    );
    if (known) return { id: known[0] };
    if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(text)) {
      // An id, or only a name with a hyphen ("bitcoin-cash"): a search by the name tells.
      const named = await find(text.replaceAll("-", " "));
      const same = named.ok
        ? named.coins.find((coin) => coin.id !== text && place(coin.name) === place(text))
        : null;
      const real = named.ok && named.coins.some((coin) => coin.id === text);
      return { id: same && !real ? same.id : text };
    }
    const got = await find(bare);
    if (!got.ok) return { answer: got };
    const exact = got.coins.filter((coin) =>
      [coin.symbol, coin.name].some((name) => [text, bare].includes(name.toLowerCase())),
    );
    if (exact.length) {
      const [first, second] = exact;
      // Copies of a known coin share its symbol; a coin among the ranked ones is meant, an unranked one is asked about.
      if (first.rank || !second) return { id: first.id, ...(first.rank ? {} : { unranked: true }) };
    }
    if (!got.coins.length)
      return { answer: fail(`No coin matches “${clean(words)}”.`, { notFound: true }) };
    const choices = (exact.length ? exact : got.coins).slice(0, 6);
    return {
      answer: fail(
        `Which coin do you mean: ${choices.map((c) => `${c.name} (${c.symbol}, ${c.id})`).join("; ")}?`,
        { needsChoice: true, choices },
      ),
    };
  }

  const timeText = (iso) => {
    const at = Date.parse(iso);
    return Number.isFinite(at)
      ? new Date(at).toLocaleString("en-IN", {
          day: "numeric",
          month: "short",
          year: "numeric",
          hour: "numeric",
          minute: "2-digit",
          timeZoneName: "short",
        })
      : "an unknown time";
  };

  /** One row of CoinPaprika's tickers, or null when it carries no price. */
  function rowOf(ticker) {
    const quotes = (ticker && ticker.quotes) || {};
    const read = (key) => {
      const quote = quotes[key];
      return quote && Number(quote.price) > 0 ? quote : null;
    };
    const usd = read("USD");
    const inr = read("INR");
    if (!usd) return null;
    return {
      id: String(ticker.id),
      name: clean(ticker.name),
      symbol: clean(ticker.symbol, 20),
      rank: Number(ticker.rank) || null,
      usd: plain(Number(usd.price)),
      inr: inr ? plain(Number(inr.price)) : null,
      change24hPct: round2(Number(usd.percent_change_24h) || 0),
      change7dPct: round2(Number(usd.percent_change_7d) || 0),
      marketCapUsd: Math.round(Number(usd.market_cap) || 0),
      at: ticker.last_updated || null,
    };
  }

  async function price(input) {
    const amount = input.amount == null ? null : Number(input.amount);
    if (amount !== null && !(amount > 0)) return fail("The amount must be more than zero.");
    const got = await resolve(input.coin || input.coinName);
    if (got.answer) return got.answer;
    const res = await ask(`/tickers/${got.id}?quotes=USD,INR`, { ttlMs: MINUTE });
    if (!res.ok) return res.status === 404 ? fail(`CoinPaprika knows no coin ${got.id}.`) : res;
    const row = rowOf(res.body);
    if (!row) return fail("CoinPaprika gave no price for this coin.");
    const only = input.currency;
    const both = (inr, usd) =>
      only === "usd" || inr === null
        ? show(usd, "usd")
        : only === "inr"
          ? show(inr, "inr")
          : `${show(inr, "inr")} (${show(usd, "usd")})`;
    const quote = (key) => Number(res.body.quotes[key].price);
    const worth =
      amount === null
        ? null
        : {
            usd: plain(quote("USD") * amount),
            inr: row.inr === null ? null : plain(quote("INR") * amount),
          };
    return {
      ok: true,
      ...row,
      ...(worth ? { amount, worth } : {}),
      cached: Boolean(res.cached),
      ...(res.stale ? { stale: true } : {}),
      source: "CoinPaprika",
      answer:
        `${worth ? `${amount} ${row.symbol} is worth ${both(worth.inr, worth.usd)}; one ` : "1 "}${row.name} (${row.symbol}) is ${both(row.inr, row.usd)}, ` +
        `${signed(row.change24hPct)} in 24 hours and ${signed(row.change7dPct)} in 7 days. Price of ${timeText(row.at)}, CoinPaprika.` +
        `${res.stale ? " Offline: this is the last price I had." : ""}` +
        `${got.unranked ? " This coin has no market rank, so be careful: copies of known names exist." : ""} ${NOTE}`,
    };
  }

  async function search(input) {
    const words = clean(input.query);
    if (words.length < 2) return fail("Say at least two letters of the coin's name.");
    const got = await find(words);
    if (!got.ok) return got;
    if (!got.coins.length) return fail(`No coin matches “${words}”.`, { notFound: true });
    const coins = got.coins.slice(0, input.limit || 10);
    return {
      ok: true,
      coins,
      ...(got.stale ? { stale: true } : {}),
      source: "CoinPaprika",
      answer: `Coins that match “${words}”: ${coins
        .map((c) => `${c.name} (${c.symbol}${c.rank ? `, rank ${c.rank}` : ", no rank"}; ${c.id})`)
        .join("; ")}.`,
    };
  }

  async function history(input) {
    const got = await resolve(input.coin || input.coinName);
    if (got.answer) return got.answer;
    // CoinPaprika's days are in universal time.
    const last = today(now(), "UTC");
    const span = readSpan(input.since || input.days ? input : { ...input, days: 30 }, last);
    if (span.error) return fail(span.error);
    const oldest = addDays(last, -FREE_DAYS);
    if (span.to <= oldest) return fail(`The free history goes back one year, to ${oldest}.`);
    const cut = span.from < oldest;
    const from = cut ? oldest : span.from;
    const res = await ask(
      `/tickers/${got.id}/historical?start=${from}&end=${addDays(span.to, 1)}&interval=1d&limit=1000`,
      {
        ttlMs: HOUR,
        ...(span.to === last
          ? { cacheKey: `history:${got.id}:${daysBetween(from, span.to)}` }
          : {}),
      },
    );
    if (!res.ok) return res.status === 404 ? fail(`CoinPaprika knows no coin ${got.id}.`) : res;
    let rows = (Array.isArray(res.body) ? res.body : [])
      .filter((row) => row && Number(row.price) > 0 && /^\d{4}-\d{2}-\d{2}T/.test(row.timestamp))
      .map((row) => ({ date: row.timestamp.slice(0, 10), price: Number(row.price) }))
      .filter((row) => row.date <= span.to)
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    if (rows.length < 2) return fail(`CoinPaprika has no prices for ${got.id} in that time.`);
    let currency = input.currency === "usd" ? "usd" : "inr";
    let stale = Boolean(res.stale);
    const notes = cut
      ? [`The free history goes back one year, so it begins on ${rows[0].date}.`]
      : [];
    if (currency === "inr") {
      // Each day at that day's reference rate; a day without one (a holiday) takes the last rate before it.
      const inr = await rates.daily("USD", "INR", addDays(rows[0].date, -10), rows.at(-1).date);
      if (inr.ok && inr.rows.length && inr.rows[0].date <= rows[0].date) {
        let at = 0;
        rows = rows.map((row) => {
          while (at + 1 < inr.rows.length && inr.rows[at + 1].date <= row.date) at += 1;
          return { date: row.date, price: row.price * inr.rows[at].rate };
        });
        stale ||= Boolean(inr.stale);
      } else {
        currency = "usd";
        notes.push("The rupee rate could not be read, so the prices are in dollars.");
      }
    }
    const first = rows[0];
    const end = rows.at(-1);
    const high = rows.reduce((a, b) => (b.price > a.price ? b : a));
    const low = rows.reduce((a, b) => (b.price < a.price ? b : a));
    const changePct = round2((end.price / first.price - 1) * 100);
    const point = (row) => ({ date: row.date, price: plain(row.price) });
    if (stale) notes.push("Offline: this is the last copy I had.");
    return {
      ok: true,
      id: got.id,
      currency: currency.toUpperCase(),
      since: first.date,
      until: end.date,
      start: plain(first.price),
      end: plain(end.price),
      changePct,
      high: point(high),
      low: point(low),
      days: rows.length,
      points: thin(rows, POINTS).map(point),
      ...(notes.length ? { notes } : {}),
      ...(stale ? { stale: true } : {}),
      source: currency === "inr" ? "CoinPaprika; Frankfurter reference rates" : "CoinPaprika",
      answer:
        `${nameOf(got.id)}: ${show(first.price, currency)} on ${first.date}, ${show(end.price, currency)} on ${end.date} (${signed(changePct)}). ` +
        `Highest ${show(high.price, currency)} on ${high.date}, lowest ${show(low.price, currency)} on ${low.date} (daily prices).` +
        `${notes.length ? ` ${notes.join(" ")}` : ""} ${NOTE}`,
    };
  }

  async function top(input) {
    const by = input.by || "size";
    const count = input.count || 10;
    // Gainers and losers are looked for among the hundred largest, where a price is not one person's trade.
    const res = await ask(`/tickers?limit=100&quotes=USD,INR`, { ttlMs: 5 * MINUTE });
    if (!res.ok) return res;
    const rows = (Array.isArray(res.body) ? res.body : []).map(rowOf).filter(Boolean);
    if (!rows.length) return fail("CoinPaprika gave no list of coins.");
    rows.sort((a, b) =>
      by === "gainers"
        ? b.change24hPct - a.change24hPct
        : by === "losers"
          ? a.change24hPct - b.change24hPct
          : (a.rank || 1e9) - (b.rank || 1e9),
    );
    const coins = rows
      .filter((row) =>
        by === "gainers" ? row.change24hPct > 0 : by === "losers" ? row.change24hPct < 0 : true,
      )
      .slice(0, count);
    const title =
      by === "size"
        ? "Largest coins"
        : `Coins that ${by === "gainers" ? "rose" : "fell"} most in 24 hours among the 100 largest`;
    if (!coins.length)
      return fail(
        `None of the 100 largest coins ${by === "gainers" ? "rose" : "fell"} in 24 hours.`,
      );
    const at = coins
      .map((coin) => coin.at)
      .filter(Boolean)
      .sort()[0];
    return {
      ok: true,
      by,
      coins,
      cached: Boolean(res.cached),
      ...(res.stale ? { stale: true } : {}),
      source: "CoinPaprika",
      answer:
        `${title}: ${coins.map((c) => `${c.name} (${c.symbol}) ${c.inr === null ? show(c.usd, "usd") : show(c.inr, "inr")} ${signed(c.change24hPct)}`).join("; ")}. ` +
        `Prices of ${timeText(at)}, CoinPaprika.${res.stale ? " Offline: this is the last list I had." : ""} ${NOTE}`,
    };
  }

  return { price, search, history, top };
}

module.exports = { create };
