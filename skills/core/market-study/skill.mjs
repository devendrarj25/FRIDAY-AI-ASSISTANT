// FRIDAY · skill: market-study
// The arithmetic behind market terms, on numbers the owner gives. Study only: no advice, no order, no broker, no live
// prices. Runs in the sandbox, offline.
import { amountFor, amounts, number, rateFor, round } from "./lib/words.mjs";
import { need, numbersOf, skillOf } from "./lib/parts.mjs";

const NOTE =
  "Arithmetic on your numbers, for study. No advice to buy or sell; FRIDAY places no order.";
const f = (value, digits = 2) => Number(value.toFixed(digits)).toLocaleString("en-IN");
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const spread = (list) =>
  Math.sqrt(list.reduce((sum, one) => sum + (one - mean(list)) ** 2, 0) / (list.length - 1));
const done = (value) => ({ ok: true, ...value, note: NOTE });
const said = (text, label) => {
  const hit = new RegExp(
    `(?:${label.source})(?:\\s*(?:is|at|of|=|:|ka|ki|pe|par))?\\s*(?:₹|rs\\.?)?\\s*(\\d+(?:\\.\\d+)?)(?!\\s*(?:%|days|period))`,
  ).exec(text);
  return hit ? Number(hit[1]) : null;
};
/** Prices in the order they came: a typed list, or what stands after a colon, or the longest run of numbers. */
function series(input, text, names = ["closes", "prices", "values"]) {
  for (const name of [...names, "text"])
    if (input[name] !== undefined && input[name] !== "") return numbersOf(input[name]);
  if (text.includes(":")) return numbersOf(undefined, text);
  const runs = text.match(/-?\d+(?:\.\d+)?(?:[\s,]+-?\d+(?:\.\d+)?)+/g) || [];
  return numbersOf(undefined, runs.sort((a, b) => b.length - a.length)[0] ?? "");
}
const periodOf = (input, text, usual) =>
  Math.max(
    2,
    Math.round(
      number(input.period ?? input.window) ??
        number(/(\d{1,3})\s*-?\s*(?:days?|periods?|dma|sma|ema)/.exec(text)?.[1]) ??
        number(
          /(?:sma|ema|rsi|period|window|moving average|average of)\s*\(?\s*(\d{1,3})\b(?!\s*[,.\d])/.exec(
            text.split(":")[0],
          )?.[1],
        ) ??
        usual,
    ),
  );
const more = (list, count) =>
  need(
    "closes",
    `I need at least ${count} prices, oldest first; ${list.length} came. Write them after a colon.`,
  );
/** Exponential average started with the plain average of the first N; one value from the Nth price on. */
function ema(list, period) {
  const k = 2 / (period + 1);
  const out = [mean(list.slice(0, period))];
  for (const price of list.slice(period)) out.push(price * k + out.at(-1) * (1 - k));
  return out;
}

const TERMS = [
  [
    /market order/,
    "Market order",
    "buys or sells at once at the best price there is; the price is not sure",
  ],
  [
    /stop[- ]limit/,
    "Stop-limit order",
    "waits for a trigger price and then becomes a limit order; it may never fill",
  ],
  [
    /stop[- ]?loss|\bstop order/,
    "Stop-loss order",
    "waits for a trigger price, then sells; after a gap the price can be far worse",
  ],
  [/limit order/, "Limit order", "trades only at the named price or better; it may never fill"],
  [
    /\bgtt\b|good till/,
    "GTT",
    "a trigger kept by the broker for up to a year; an order goes out only when it is hit",
  ],
  [/\bioc\b|immediate or cancel/, "IOC", "fills what it can at once and cancels the rest"],
  [
    /\bfifo\b|first in/,
    "FIFO",
    "the oldest shares count as sold first; Indian demat shares follow this rule",
  ],
  [
    /\blifo\b|last in/,
    "LIFO",
    "the newest shares count as sold first; not allowed for Indian demat shares",
  ],
  [
    /\bhifo\b|highest in/,
    "HIFO",
    "the dearest shares count as sold first; not allowed for Indian demat shares",
  ],
  [
    /specific identification|specific lot/,
    "Specific identification",
    "the seller names the lot; not possible for shares in an Indian demat account",
  ],
  [
    /idiosyncratic|unsystematic/,
    "Own (unsystematic) risk",
    "belongs to one company; it shrinks when many different ones are held",
  ],
  [
    /systematic risk|market risk/,
    "Market (systematic) risk",
    "hits all shares together; spreading does not remove it",
  ],
  [
    /\bbeta\b/,
    "Beta",
    "how much a share moved for each 1% move of the index: 1.2 means 1.2% on average; give two return lists to work it out",
  ],
  [
    /volatility/,
    "Volatility",
    "the spread of returns around their average; give returns to work it out",
  ],
];

const PARTS = [
  {
    id: "rsi",
    was: ["mkt-rsi-explainer"],
    gate: /\brsi\b|relative strength|आरएसआई/,
    run(input, text) {
      const period = periodOf(input, text, 14);
      const list = series(input, text);
      if (!list.length && !/value|calculate|nikalo|compute/.test(text))
        return done({
          answer: `RSI compares the average rise with the average fall of the last ${period} closes, smoothed as Wilder did: 100 - 100/(1 + rise/fall). Above 70 is called overbought, below 30 oversold; a strong trend can stay there for weeks. Give ${period + 1} or more closes and I work it out.`,
          period,
        });
      if (list.length < period + 1) return more(list, period + 1);
      let gain = 0;
      let loss = 0;
      for (let i = 1; i <= period; i += 1) {
        const move = list[i] - list[i - 1];
        if (move > 0) gain += move;
        else loss -= move;
      }
      gain /= period;
      loss /= period;
      for (let i = period + 1; i < list.length; i += 1) {
        const move = list[i] - list[i - 1];
        gain = (gain * (period - 1) + Math.max(0, move)) / period;
        loss = (loss * (period - 1) + Math.max(0, -move)) / period;
      }
      const rsi = gain + loss === 0 ? 50 : loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
      return done({
        answer: `RSI(${period}) is ${f(rsi)} on ${list.length} closes, with Wilder's smoothing: ${rsi >= 70 ? "in the zone called overbought" : rsi <= 30 ? "in the zone called oversold" : "between 30 and 70"}.`,
        rsi: round(rsi),
        period,
        averageGain: round(gain),
        averageLoss: round(loss),
      });
    },
  },
  {
    id: "macd",
    was: ["mkt-macd-explainer"],
    gate: /\bmacd\b/,
    run(input, text) {
      const list = series(input, text);
      if (!list.length)
        return done({
          answer:
            "MACD is the 12-day exponential average minus the 26-day one; the signal is the 9-day average of that line, the histogram their difference. Give 35 or more closes and I work it out.",
        });
      if (list.length < 35) return more(list, 35);
      const fast = ema(list, 12).slice(14);
      const slow = ema(list, 26);
      const line = slow.map((one, at) => fast[at] - one);
      const signal = ema(line, 9).at(-1);
      return done({
        answer: `MACD ${f(line.at(-1), 4)}, signal ${f(signal, 4)}, histogram ${f(line.at(-1) - signal, 4)}: the line is ${line.at(-1) >= signal ? "above" : "below"} its signal.`,
        macd: line.at(-1),
        signal,
        histogram: line.at(-1) - signal,
      });
    },
  },
  {
    id: "bollinger",
    was: ["mkt-bollinger-explainer"],
    gate: /bollinger/,
    run(input, text) {
      const period = periodOf(input, text, 20);
      const k = number(input.k) ?? 2;
      const list = series(input, text);
      if (!list.length)
        return done({
          answer: `Bollinger bands: the ${period}-day average, and ${k} standard deviations above and below it. Narrow bands mean quiet days. Give ${period} or more closes and I work them out.`,
        });
      if (list.length < period) return more(list, period);
      const last = list.slice(-period);
      const middle = mean(last);
      // Bollinger himself divides by N, not by N - 1.
      const stdev = Math.sqrt(last.reduce((sum, one) => sum + (one - middle) ** 2, 0) / period);
      const [upper, lower] = [middle + k * stdev, middle - k * stdev];
      const at = stdev ? (list.at(-1) - lower) / (upper - lower) : 0.5;
      return done({
        answer: `Upper ${f(upper)}, middle ${f(middle)}, lower ${f(lower)} (${period} closes, ${k} deviations); the last close stands at ${f(at * 100, 0)}% of the way from the lower to the upper band.`,
        upper: round(upper),
        middle: round(middle),
        lower: round(lower),
        stdev: round(stdev),
        period,
        k,
      });
    },
  },
  {
    id: "average",
    was: ["mkt-sma-from-series"],
    gate: /\bsma\b|\bema\b|moving average|\bdma\b|मूविंग एवरेज/,
    run(input, text) {
      const list = series(input, text);
      const period = periodOf(input, text, Math.min(20, Math.max(2, list.length)));
      if (list.length < period) return more(list, period);
      const plainOne = mean(list.slice(-period));
      const quick = ema(list, period).at(-1);
      return done({
        answer: `${period}-day average ${f(plainOne)} (exponential ${f(quick)}); the last price ${f(list.at(-1))} is ${f(Math.abs(list.at(-1) / plainOne - 1) * 100)}% ${list.at(-1) >= plainOne ? "above" : "below"} it.`,
        sma: round(plainOne),
        ema: round(quick),
        period,
        window: list.slice(-period),
      });
    },
  },
  {
    id: "drawdown",
    was: ["mkt-max-drawdown"],
    gate: /draw ?down|peak to trough/,
    run(input, text) {
      const list = series(input, text, ["values", "equity", "prices", "closes"]);
      if (list.length < 2) return more(list, 2);
      let peak = list[0];
      let worst = { pct: 0, peak, trough: peak };
      for (const value of list) {
        peak = Math.max(peak, value);
        const pct = peak > 0 ? (peak - value) / peak : 0;
        if (pct > worst.pct) worst = { pct, peak, trough: value };
      }
      return done({
        answer: worst.pct
          ? `The deepest fall is ${f(worst.pct * 100)}%, from ${f(worst.peak)} to ${f(worst.trough)}; ${f((worst.peak / worst.trough - 1) * 100)}% is needed to get back.`
          : "The curve never fell below an earlier high.",
        maxDrawdownPct: round(worst.pct * 100),
        peak: worst.peak,
        trough: worst.trough,
      });
    },
  },
  {
    id: "sharpe",
    was: ["mkt-sharpe"],
    gate: /sharpe/,
    run(input, text) {
      const list = series(input, text, ["returns", "values"]);
      if (list.length < 2)
        return need(
          "returns",
          "I need at least two returns per period, in percent, after a colon.",
        );
      const free = number(input.rf) ?? rateFor(text.split(":")[0], /risk[- ]?free|\brf\b/) ?? 0;
      const dev = spread(list);
      if (!dev)
        return {
          ok: false,
          error: "All returns are the same, so there is no spread to divide by.",
        };
      const each = (mean(list) - free) / dev;
      const steps = /month/.test(text)
        ? 12
        : /week/.test(text)
          ? 52
          : /dai|day/.test(text)
            ? 252
            : 1;
      return done({
        answer: `Sharpe ratio ${f(each, 3)} per period${steps > 1 ? `, ${f(each * Math.sqrt(steps))} a year` : ""}: mean ${f(mean(list), 3)}, spread ${f(dev, 3)}, risk-free ${free} (same period).`,
        sharpe: round(each),
        ...(steps > 1 ? { yearly: round(each * Math.sqrt(steps)) } : {}),
        mean: round(mean(list)),
        stdev: round(dev),
        rf: free,
      });
    },
  },
  {
    id: "correlation",
    was: ["mkt-return-correlation"],
    gate: /correlat/,
    fields: ["seriesA", "seriesB"],
    run(input, text) {
      const lists = input.seriesA
        ? [numbersOf(input.seriesA), numbersOf(input.seriesB)]
        : text
            .replace(/^[^:\d]*:?/, "")
            .split(/\bvs\.?\b|\band\b|;|\n|\|/)
            .map((part) => numbersOf(undefined, part))
            .filter((list) => list.length > 1);
      const [a, b] = lists;
      if (!a?.length || !b?.length)
        return need(
          ["seriesA", "seriesB"],
          "I need two lists of returns, for example: correlation 1 2 3 vs 2 4 5.",
        );
      if (a.length !== b.length)
        return { ok: false, error: `The lists must be equally long: ${a.length} and ${b.length}.` };
      if (a.length < 3) return need(["seriesA", "seriesB"], "I need at least three pairs.");
      const [ma, mb] = [mean(a), mean(b)];
      const top = a.reduce((sum, one, at) => sum + (one - ma) * (b[at] - mb), 0);
      const low = Math.sqrt(
        a.reduce((s, x) => s + (x - ma) ** 2, 0) * b.reduce((s, x) => s + (x - mb) ** 2, 0),
      );
      if (!low) return { ok: false, error: "One list never changes, so there is no correlation." };
      const r = top / low;
      const beta = top / b.reduce((s, x) => s + (x - mb) ** 2, 0);
      return done({
        answer: `Correlation ${f(r, 3)}: they ${Math.abs(r) < 0.3 ? "hardly move together" : `move ${r > 0 ? "together" : "against each other"}${Math.abs(r) > 0.7 ? " strongly" : ""}`}. Beta of the first to the second is ${f(beta, 3)}.`,
        correlation: round(r),
        beta: round(beta),
        pairs: a.length,
      });
    },
  },
  {
    id: "position-size",
    was: ["mkt-position-size"],
    gate: /position siz|how many shares|kitne share/,
    fields: ["capital", "riskPct", "entry", "stop"],
    run(input, text) {
      const taken = new Set();
      const stop = number(input.stop) ?? said(text, /stop(?: ?loss)?|\bsl\b/);
      const entry = number(input.entry) ?? said(text, /entry|buy|price/);
      const risk = number(input.riskPct) ?? rateFor(text);
      const capital =
        number(input.capital) ??
        amountFor(text, /capital|account|total money/, taken) ??
        amounts(text).filter((one) => one.scaled)[0]?.value ??
        null;
      const gone = Object.entries({ capital, riskPct: risk, entry, stop })
        .filter(([, value]) => value === null)
        .map(([name]) => name);
      if (gone.length)
        return need(
          gone,
          `I need ${gone.map((name) => ({ capital: "the capital", riskPct: "the percent risked", entry: "the entry price", stop: "the stop price" })[name]).join(", ")}, for example: position size, capital 5 lakh, risk 1%, entry 250, stop 240.`,
        );
      if (entry === stop) return { ok: false, error: "Entry and stop are the same price." };
      const money = (capital * risk) / 100;
      const count = Math.floor(money / Math.abs(entry - stop) + 1e-9);
      const cost = count * entry;
      return done({
        answer: `${f(count, 0)} shares ${entry > stop ? "" : "sold short "}risk ${f(money)} (${risk}% of ${f(capital)}) with ${f(Math.abs(entry - stop))} a share; they cost ${f(cost)}${cost > capital ? ", more than the capital: the capital allows " + f(Math.floor(capital / entry), 0) : ""}.`,
        units: count,
        riskAmount: round(money),
        perShare: round(Math.abs(entry - stop)),
        cost: round(cost),
        side: entry > stop ? "long" : "short",
      });
    },
  },
  {
    id: "risk-reward",
    was: ["mkt-risk-reward"],
    gate: /risk[ /:-]*(?:to[ -])?reward|\br:r\b/,
    fields: ["entry", "stop", "target"],
    run(input, text) {
      const [entry, stop, target] = [
        number(input.entry) ?? said(text, /entry|buy/),
        number(input.stop) ?? said(text, /stop(?: ?loss)?|\bsl\b/),
        number(input.target) ?? said(text, /target|\btp\b/),
      ];
      const gone = Object.entries({ entry, stop, target })
        .filter(([, value]) => value === null)
        .map(([name]) => name);
      if (gone.length)
        return need(
          gone,
          `I need ${gone.join(", ")}, for example: risk reward entry 100, stop 95, target 115.`,
        );
      const risk = Math.abs(entry - stop);
      if (!risk) return { ok: false, error: "Entry and stop are the same price." };
      if (Math.sign(entry - stop) !== Math.sign(target - entry))
        return { ok: false, error: "Stop and target stand on the same side of the entry." };
      const reward = Math.abs(target - entry);
      return done({
        answer: `1 to ${f(reward / risk)}: ${f(risk)} at risk for ${f(reward)}. It breaks even when ${f((risk / (risk + reward)) * 100, 1)}% of such trades win, before costs.`,
        ratio: round(reward / risk),
        risk: round(risk),
        reward: round(reward),
        breakEvenWinPct: round((risk / (risk + reward)) * 100),
      });
    },
  },
  {
    id: "expectancy",
    was: ["mkt-expectancy"],
    gate: /expectancy/,
    fields: ["winRate", "avgWin", "avgLoss"],
    run(input, text) {
      let win = number(input.winRate) ?? rateFor(text, /win(?: rate)?/) ?? rateFor(text);
      const [gain, loss] = [
        number(input.avgWin) ?? said(text, /(?:avg|average) (?:win|gain|profit)/),
        number(input.avgLoss) ?? said(text, /(?:avg|average) loss/),
      ];
      const gone = Object.entries({ winRate: win, avgWin: gain, avgLoss: loss })
        .filter(([, value]) => value === null)
        .map(([name]) => name);
      if (gone.length)
        return need(
          gone,
          `I need ${gone.join(", ")}, for example: expectancy win rate 45%, average win 300, average loss 150.`,
        );
      if (win > 1) win /= 100;
      if (win > 1) return { ok: false, error: "The win rate is above 100%." };
      const each = win * gain - (1 - win) * Math.abs(loss);
      return done({
        answer: `${f(each)} a trade on average: ${f(win * 100, 1)}% x ${f(gain)} minus ${f((1 - win) * 100, 1)}% x ${f(Math.abs(loss))}.${each < 0 ? " It loses in the long run." : ""}`,
        expectancy: round(each),
        winRate: win,
      });
    },
  },
  {
    id: "break-even",
    was: ["mkt-break-even"],
    gate: /break[- ]?even(?:.*(?:fee|brokerage|share|trade))/,
    fields: ["entry", "fees", "shares"],
    run(input, text) {
      const [entry, fees, shares] = [
        number(input.entry) ?? said(text, /entry|price|bought at|buy at/),
        number(input.fees) ?? said(text, /fees?|brokerage|costs?|charges?/),
        number(input.shares) ?? number(/(\d+)\s*shares?/.exec(text)?.[1]),
      ];
      const gone = Object.entries({ entry, fees, shares })
        .filter(([, value]) => value === null)
        .map(([name]) => name);
      if (gone.length)
        return need(
          gone,
          `I need ${gone.join(", ")}, for example: break-even, entry 250, 40 shares, fees 60 in all.`,
        );
      if (!shares) return { ok: false, error: "The number of shares must be above zero." };
      const short = /short/.test(`${input.side ?? ""} ${text}`);
      const price = entry + ((short ? -1 : 1) * fees) / shares;
      return done({
        answer: `Break-even at ${f(price)}: ${f(fees / shares)} a share for costs of ${f(fees)}.`,
        breakEven: round(price),
        perShare: round(fees / shares),
        side: short ? "short" : "long",
      });
    },
  },
  {
    id: "instalments",
    was: ["mkt-dca-schedule"],
    gate: /\bdca\b|cost averag|equal buys|average down|averag.*\d+\s*shares?|avg price|average price/,
    fields: ["total", "periods"],
    run(input, text) {
      // "100 shares at 200, 50 at 150": what the lots cost on average.
      const lots = [
        ...text.matchAll(
          /(\d+(?:\.\d+)?)\s*(?:shares?|units?|qty)?\s*(?:at|@|ka rate)\s*(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)/g,
        ),
      ].map((hit) => [Number(hit[1]), Number(hit[2])]);
      if (lots.length >= 2) {
        const count = lots.reduce((sum, [shares]) => sum + shares, 0);
        const paid = lots.reduce((sum, [shares, price]) => sum + shares * price, 0);
        return done({
          answer: `${f(count, 0)} shares for ${f(paid)}: ${f(paid / count)} each on average. That is the price they have to reach before costs; buying more of a falling share also puts more at risk.`,
          units: count,
          cost: round(paid),
          averageCost: round(paid / count),
        });
      }
      const total =
        number(input.total) ?? amounts(text).sort((a, b) => b.value - a.value)[0]?.value ?? null;
      const prices = Array.isArray(input.prices)
        ? input.prices.map(Number)
        : text.includes(":")
          ? numbersOf(undefined, text)
          : [];
      const periods =
        number(input.periods) ??
        (prices.length ||
          number(
            /(\d+)\s*(?:equal |monthly |weekly )?(?:buys|parts|times|months|weeks|instal)/.exec(
              text,
            )?.[1],
          ));
      if (!total || !periods)
        return need(
          !total ? "total" : "periods",
          "I need the whole amount and the number of equal buys, for example: cost averaging 1.2 lakh in 6 buys: 100 90 80 95 105 110.",
        );
      const each = total / periods;
      const price = number(input.price);
      const list = prices.length === periods ? prices : price ? Array(periods).fill(price) : [];
      const units = list.reduce((sum, one) => sum + each / one, 0);
      return done({
        answer: `${periods} buys of ${f(each)}${units ? `: ${f(units, 3)} units at ${f(total / units)} on average (the plain mean of the prices is ${f(mean(list))})` : ""}.`,
        perBuy: round(each),
        ...(units ? { units: round(units), averageCost: round(total / units) } : {}),
      });
    },
  },
  {
    id: "mix",
    was: ["mkt-allocation-mix"],
    gate: /allocation|portfolio mix|rebalanc/,
    run(input, text, raw) {
      const rows = [
        ...String(input.text ?? raw).matchAll(
          /([\p{L}][\p{L}\p{M} &-]{1,30}?)\s*[:=\s]\s*(\d+(?:\.\d+)?)\s*(%|lakh|crore|k)?/giu,
        ),
      ]
        .map((hit) => ({
          name: hit[1].replace(/^(?:allocation|portfolio|mix|my|of|and|rebalance)\s+/gi, "").trim(),
          weight: Number(hit[2]) * ({ lakh: 1e5, crore: 1e7, k: 1e3 }[hit[3]?.toLowerCase()] ?? 1),
        }))
        .filter((row) => row.name && row.weight > 0);
      if (rows.length < 2)
        return need(
          "text",
          "I need the names with their weights or amounts, for example: allocation equity 60, debt 30, gold 20.",
        );
      const total = rows.reduce((sum, row) => sum + row.weight, 0);
      const out = rows.map((row) => ({
        name: row.name,
        given: row.weight,
        percent: round((row.weight / total) * 100),
      }));
      return done({
        answer: `${out.map((row) => `${row.name} ${f(row.percent, 1)}%`).join(", ")}${Math.abs(total - 100) > 0.01 && rows.every((row) => row.weight <= 100) ? ` (your numbers add up to ${f(total)}, so they were scaled to 100)` : ""}. The largest is ${[...out].sort((a, b) => b.percent - a.percent)[0].name}.`,
        rows: out,
        sumGiven: round(total),
      });
    },
  },
  {
    id: "dividend",
    was: ["mkt-dividend-yield"],
    gate: /dividend yield|dividend/,
    fields: ["price", "annualDividend"],
    run(input, text) {
      const [price, dividend, eps] = [
        number(input.price) ??
          said(text, /price|share at/) ??
          number(
            /dividend(?: yield)?\s*(?:of\s*)?(?:₹|rs\.?)?\s*\d+(?:\.\d+)?\s*(?:on|per|at)\s*(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)/.exec(
              text,
            )?.[1],
          ),
        number(input.annualDividend) ??
          said(text, /dividend(?: per share)?/) ??
          number(
            /dividend(?: yield)?\s*(?:of\s*)?(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)\s*(?:on|per|at)\b/.exec(
              text,
            )?.[1],
          ),
        number(input.eps) ?? said(text, /\beps\b/),
      ];
      if (!price || dividend === null)
        return need(
          !price ? "price" : "annualDividend",
          "I need the price and the yearly dividend per share, for example: dividend yield price 500, dividend 12, eps 40.",
        );
      return done({
        answer: `Yield ${f((dividend / price) * 100)}% a year${eps ? `; ${f((dividend / eps) * 100, 1)}% of the profit is paid out` : ""}. Dividends are taxed at the slab rate.`,
        yieldPct: round((dividend / price) * 100),
        ...(eps ? { payoutPct: round((dividend / eps) * 100) } : {}),
      });
    },
  },
  {
    id: "pe",
    was: ["mkt-pe-ratio"],
    gate: /\bp\s?\/?\s?e\b(?: ratio)?|\bpeg\b|price to earnings/,
    fields: ["price", "eps"],
    run(input, text) {
      const [price, eps] = [
        number(input.price) ?? said(text, /price/),
        number(input.eps) ?? said(text, /\beps\b|earnings/),
      ];
      const growth = number(input.growthPct) ?? rateFor(text, /growth/);
      if (!price || eps === null)
        return need(
          !price ? "price" : "eps",
          "I need the price and the earnings per share, for example: P/E price 500, eps 25, growth 15%.",
        );
      if (eps <= 0)
        return done({
          answer: "The company has no profit per share, so a P/E says nothing here.",
          pe: null,
        });
      const pe = price / eps;
      return done({
        answer: `P/E ${f(pe)}: ${f(pe)} years of today's profit; earnings yield ${f((eps / price) * 100)}%${growth ? `; PEG ${f(pe / growth)}` : ""}. Compare only within one industry.`,
        pe: round(pe),
        earningsYieldPct: round((eps / price) * 100),
        ...(growth ? { peg: round(pe / growth) } : {}),
      });
    },
  },
  {
    id: "candle",
    was: ["mkt-candlestick-patterns"],
    gate: /candle|\bdoji\b|\bhammer\b|shooting star|marubozu/,
    fields: ["open", "high", "low", "close"],
    run(input, text) {
      const [o, h, l, c] = ["open", "high", "low", "close"].map(
        (name) => number(input[name]) ?? said(text, new RegExp(`\\b${name}|\\b${name[0]}\\b`)),
      );
      if ([o, h, l, c].some((one) => one === null))
        return need(
          ["open", "high", "low", "close"].filter((_, at) => [o, h, l, c][at] === null),
          "I need open, high, low and close of the bar, for example: candle open 100, high 110, low 80, close 108.",
        );
      if (h < Math.max(o, c) || l > Math.min(o, c))
        return {
          ok: false,
          error: "The high must be the highest and the low the lowest of the four prices.",
        };
      const range = h - l;
      if (!range)
        return { ok: false, error: "High and low are the same: there is no shape to name." };
      const [body, up, down] = [Math.abs(c - o), h - Math.max(o, c), Math.min(o, c) - l];
      const shape =
        body / range < 0.1
          ? ["doji", "buyers and sellers ended even"]
          : body / range > 0.9
            ? [`${c > o ? "bullish" : "bearish"} marubozu`, "one side ruled all day"]
            : down >= 2 * body && up <= body
              ? [
                  "hammer shape",
                  "sold down and bought back; after a rise the same shape is called hanging man",
                ]
              : up >= 2 * body && down <= body
                ? [
                    "shooting star shape",
                    "bought up and sold back; after a fall it is called inverted hammer",
                  ]
                : ["ordinary bar", "no named shape"];
      return done({
        answer: `${shape[0][0].toUpperCase()}${shape[0].slice(1)}: ${shape[1]}. Body ${f(body)} of a range of ${f(range)}, upper wick ${f(up)}, lower wick ${f(down)}. One bar proves nothing.`,
        pattern: shape[0],
        body: round(body),
        range: round(range),
        upper: round(up),
        lower: round(down),
      });
    },
  },
  {
    id: "levels",
    was: ["mkt-support-resistance"],
    gate: /support|resistance|सपोर्ट/,
    run(input, text) {
      const list = series(input, text);
      if (list.length < 3)
        return need(
          "prices",
          "I need at least three highs or lows after a colon, for example: support and resistance: 100 101 118 100.5 119.",
        );
      const near = (number(input.tolerancePct) ?? 1) / 100;
      const bands = [];
      for (const price of [...list].sort((a, b) => a - b)) {
        const band = bands.at(-1);
        if (band && price / band.min - 1 <= near + 1e-9) {
          band.max = price;
          band.touches += 1;
        } else bands.push({ min: price, max: price, touches: 1 });
      }
      const firm = bands.filter((band) => band.touches > 1);
      const last = list.at(-1);
      const name = (band) =>
        band.max < last ? "below" : band.min > last ? "above" : "at the last price";
      return done({
        answer: firm.length
          ? `${firm.length} levels touched more than once: ${firm.map((band) => `${f(band.min)}${band.max > band.min ? ` to ${f(band.max)}` : ""} (${band.touches} times, ${name(band)})`).join(", ")}.`
          : `No price was touched twice within ${near * 100}%.`,
        bands: bands.map((band) => ({ ...band, side: name(band) })),
        last,
      });
    },
  },
  {
    id: "terms",
    was: ["mkt-order-types", "mkt-beta-terms", "mkt-tax-lot-terms"],
    gate: /market order|limit order|stop[- ]?(?:loss|limit)|stop order|order types?|\bgtt\b|\bioc\b|\bfifo\b|\blifo\b|\bhifo\b|tax[- ]lot|\bbeta\b|volatility|systematic|idiosyncratic/,
    run(input, text) {
      const ask = `${text} ${String(input.text ?? "").toLowerCase()}`;
      const list = numbersOf(undefined, ask.includes(":") ? ask : "");
      let found = TERMS.filter(([re]) => re.test(ask));
      if (!found.length)
        found =
          /order/.test(ask) || input.part === "mkt-order-types"
            ? TERMS.slice(0, 6)
            : /lot/.test(ask) || input.part === "mkt-tax-lot-terms"
              ? TERMS.slice(6, 10)
              : TERMS.slice(10);
      const vol = list.length > 1 ? spread(list) : null;
      return done({
        answer: `${found.map(([, name, what]) => `${name}: ${what}`).join(". ")}.${vol === null ? "" : ` Your ${list.length} returns: spread ${f(vol, 3)}, variance ${f(vol * vol, 3)}.`}`,
        terms: found.map(([, name, what]) => ({ name, what })),
        ...(vol === null ? {} : { volatility: round(vol), variance: round(vol * vol) }),
      });
    },
  },
];

export const run = skillOf(
  PARTS,
  "Name the measure and give the numbers, for example: RSI: 44 44.3 44.1 …, or risk reward entry 100, stop 95, target 115.",
);
export default run;
