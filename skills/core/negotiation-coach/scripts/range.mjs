// The numbers of a negotiation before it starts: what to open with, where to go next, where to stop.
// You want more (salary, price you ask):  {"side":"seller","walkAway":900000,"target":1200000,"current":800000}
// You want to pay less (rent, a vendor):  {"side":"buyer","walkAway":30000,"target":24000,"theirOffer":32000}
// "market":[low,high] keeps the opening believable; "step" is what amounts are rounded to.
import { amountFor, given as read, say, stop } from "./words.mjs";
const given = read();
if (given.prompt) {
  // "abhi 8 lakh milta hai, 12 lakh chahiye, 9 lakh se kam nahi"
  const text = given.prompt;
  const taken = new Set();
  given.current ??=
    amountFor(text, /current(?:ly)?|now|abhi|right now|अभी|aaj|earn/, taken) ?? undefined;
  given.theirOffer ??=
    amountFor(
      text,
      /(?:their|they|vendor|company|landlord|makan malik|unka|unhone|wo|उनका|उन्होंने)\s*(?:is\s*)?(?:offer(?:ed|s|ing)?|ask(?:s|ed|ing)?(?: for)?|quote[sd]?|bol\S*|de rah\S*|मांग\S*)?/,
      taken,
    ) ?? undefined;
  given.walkAway ??=
    amountFor(
      text,
      /minimum|at least|least|not below|not above|at most|maximum|max|walk ?away|se kam nahi|se zyada nahi|kam se kam|zyada se zyada|से कम नहीं|से ज़्यादा नहीं|कम से कम/,
      taken,
    ) ?? undefined;
  given.target ??=
    amountFor(text, /want|target|hope|expect|goal|chahiye|chahta|chahti|चाहिए|चाहता/, taken) ??
    undefined;
  if (!given.side && /rent|kiraya|vendor|supplier|buy|discount|kharid|किराया|खरीद/i.test(text))
    given.side = "buyer";
}
const need = ["walkAway", "target"].filter((name) => !(Number(given[name]) > 0));
if (need.length)
  stop(
    `I need ${need.map((name) => (name === "target" ? "the amount you hope for" : "the last amount you would still accept")).join(" and ")}.`,
  );
const side =
  given.side === "buyer"
    ? "buyer"
    : given.side === "seller"
      ? "seller"
      : given.target >= given.walkAway
        ? "seller"
        : "buyer";
const up = side === "seller" ? 1 : -1;
const [walkAway, target] = [Number(given.walkAway), Number(given.target)];
if ((target - walkAway) * up <= 0)
  stop(
    side === "seller"
      ? "What you hope for must be more than the least you accept."
      : "What you hope to pay must be less than the most you would pay.",
  );
const size = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(walkAway, target))) - 2);
const step = Number(given.step) > 0 ? Number(given.step) : size;
const round = (value) => Math.round(value / step) * step;
const money = (value) => `₹${Math.round(value).toLocaleString("en-IN")}`;
const notes = [];
let open = target + (target - walkAway) * 0.5;
const market = Array.isArray(given.market)
  ? given.market.map(Number).filter((value) => value > 0)
  : [];
if (market.length === 2) {
  const [low, high] = [Math.min(...market), Math.max(...market)];
  const edge = side === "seller" ? high * 1.1 : low * 0.9;
  if ((open - edge) * up > 0) {
    open = Math.max(edge * up, target * up) * up;
    notes.push(
      `The opening is held near the market (${money(low)} to ${money(high)}) so it can be explained.`,
    );
  }
  if ((target - (side === "seller" ? high : low)) * up > 0)
    notes.push(
      "What you hope for lies outside the market: bring a reason that is about you, or another offer.",
    );
}
open = round(open);
// Below the goal each step is half of the one before: smaller and smaller steps say that the end is near.
const steps = [open];
for (const part of [0, 0.5, 0.75]) {
  const next = round(target + (walkAway - target) * part);
  if (next !== steps.at(-1) && (next - walkAway) * up > 0) steps.push(next);
}
const out = { side, open, target, walkAway, steps };
if (Number(given.current) > 0) {
  const raise = (value) => Math.round((value / given.current - 1) * 1000) / 10;
  out.changePercent = { open: raise(open), target: raise(target), walkAway: raise(walkAway) };
}
let verdict = "";
if (Number(given.theirOffer) > 0) {
  const offer = Number(given.theirOffer);
  const state =
    (offer - target) * up >= 0 ? "take" : (offer - walkAway) * up >= 0 ? "go on" : "too far";
  out.theirOffer = { amount: offer, state };
  verdict = {
    take: ` Their ${money(offer)} is already what you hope for: ask for one small thing beside the money and agree.`,
    "go on": ` Their ${money(offer)} is acceptable but not your goal: name a reason and ask for ${money(round((offer + target) / 2 + up * Math.abs(target - offer) * 0.25))}.`,
    "too far": ` Their ${money(offer)} is past your last amount: say no kindly, keep the door open, and use your other plan.`,
  }[state];
}
if (!given.alternative)
  notes.push(
    "What do you do if this fails? Write that down first; it decides how firm you can be.",
  );
out.notes = notes;
out.answer = `Open with ${money(open)}, aim for ${money(target)}, and do not go ${side === "seller" ? "below" : "above"} ${money(walkAway)}. Steps: ${steps.map(money).join(", ")}.${verdict}${notes.length ? ` ${notes.join(" ")}` : ""}`;
say(out);
