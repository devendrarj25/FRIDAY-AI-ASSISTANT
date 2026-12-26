// The papers, photo, fee and steps for one government form, and what is still missing from what the owner has.
import { given, longDate, plain, say, stop } from "./words.mjs";
import list from "../references/papers.json" with { type: "json" };

const input = given();
const text = plain(input.prompt);
const today = input.today || new Date().toISOString().slice(0, 10);
const service =
  list.services.find((row) => row.id === input.service) ||
  [...list.services]
    .sort((a, b) => b.say.length - a.say.length)
    .filter((row) => row.id === "passport-renew")
    .find((row) => new RegExp(row.say).test(text)) ||
  list.services.find((row) => new RegExp(row.say).test(text));
if (!service) stop(`I need which form it is: ${list.services.map((row) => row.name).join(", ")}.`);

const have = (
  Array.isArray(input.have) ? input.have.join(" , ") : String(input.have ?? "")
).toLowerCase();
const KNOWN =
  /aadhaar|birth certificate|10th certificate|pan\b|driving licence|voter|passbook|electricity|rent agreement|old passport|cheque/g;
const papers = service.papers.map((paper) => ({
  paper,
  ...(have
    ? { have: (paper.toLowerCase().match(KNOWN) || []).some((word) => have.includes(word.trim())) }
    : {}),
}));
const missing = papers.filter((row) => row.have === false);
const over = service.to && today > service.to;
say({
  answer:
    `${service.name}: ${service.papers.length} papers, fee ${service.fee}, on ${service.site}.` +
    (have
      ? missing.length
        ? ` Still missing: ${missing.map((row) => row.paper.split(":")[0]).join("; ")}.`
        : " You have everything on the list."
      : "") +
    (over
      ? ` This list was valid until ${longDate(service.to)}: look at the site for the new one.`
      : ""),
  service: service.id,
  papers,
  photo: service.photo,
  fee: service.fee,
  steps: service.steps,
  traps: service.traps,
  site: service.site,
  validFrom: service.from,
  ...(service.to ? { validUntil: service.to } : {}),
  checkedAt: list.checkedAt,
});
