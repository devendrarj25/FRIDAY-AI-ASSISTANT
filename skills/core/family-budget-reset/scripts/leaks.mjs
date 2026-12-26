// Sorts statement lines into heads, ties the sum, and finds where money leaks. Input: `statement` (CSV or lines) or the prompt.
import {
  amountFor,
  amounts,
  dates,
  given,
  inr,
  number,
  plain,
  round,
  say,
  stop,
} from "./words.mjs";

const HEADS = [
  ["Loan and EMI", /\bemi\b|loan|nach|ecs|bajaj fin/],
  ["Rent", /\brent\b|kiraya|nobroker|society|maintenance/],
  [
    "Food ordered",
    /swiggy|zomato|eatsure|domino|pizza|restaurant|cafe|hotel|mcd|kfc|biryani|dhaba/,
  ],
  [
    "Groceries",
    /blinkit|zepto|instamart|bigbasket|dmart|grocer|kirana|ration|sabzi|milk|doodh|reliance fresh|jiomart/,
  ],
  ["Shopping", /amazon|flipkart|myntra|meesho|ajio|nykaa|mall|shopping|lifestyle|croma/],
  [
    "Subscriptions",
    /netflix|prime|hotstar|jiohotstar|spotify|youtube|google one|icloud|apple\.com|subscription|zee5|sonyliv|gym|adobe|membership/,
  ],
  [
    "Travel",
    /uber|ola\b|rapido|irctc|petrol|fuel|hpcl|bpcl|iocl|indian oil|fastag|metro|redbus|makemytrip|indigo|toll/,
  ],
  [
    "Bills",
    /electric|bijli|discom|water bill|gas|airtel|jio\b|vodafone|\bvi\b|bsnl|broadband|recharge|dth|tata play/,
  ],
  ["Health", /pharmacy|medic|apollo|hospital|clinic|doctor|1mg|pharmeasy|netmeds|lab/],
  ["School", /school|tuition|college|fees\b|coaching|books|byju|unacademy/],
  ["Insurance", /insurance|lic\b|premium|policybazaar/],
  ["Savings", /sip|mutual fund|zerodha|groww|ppf|\brd\b|\bfd\b|nps|savings/],
  ["Bank charges", /charge|penalty|late fee|\bgst\b|interest charged|min bal|annual fee/],
  ["Cash", /atm|cash|nwd/],
];
const MUST = new Set([
  "Loan and EMI",
  "Rent",
  "Groceries",
  "Bills",
  "Health",
  "School",
  "Insurance",
  "Savings",
]);

const input = given();
const source = String(input.statement ?? input.prompt ?? "");
const lines = source
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);
const rows = [];
let skipped = 0;
let credit = 0;
let head = null;
for (const line of lines) {
  const cells = (line.match(/"[^"]*"|[^,\t|]*/g) || [])
    .filter((cell, at, all) => cell !== "" || all[at - 1] === "")
    .map((cell) => cell.replace(/^"|"$/g, "").trim());
  const low = cells.map((cell) => cell.toLowerCase());
  if (!head && !dates(line).length && low.some((cell) => /debit|withdrawal|amount/.test(cell))) {
    const find = (re) => low.findIndex((cell) => re.test(cell));
    head = {
      out: find(/debit|withdrawal|^dr/),
      in: find(/credit|deposit|^cr/),
      amount: find(/^amount|amount$/),
      kind: find(/type|dr\/cr/),
      text: find(/narration|description|particular|details|remark/),
    };
    continue;
  }
  if (!/\d/.test(line)) continue;
  const value = (at) => (at >= 0 ? Number(String(cells[at] ?? "").replace(/[₹,\s]/g, "")) || 0 : 0);
  let amount = 0;
  let text = line;
  if (head) {
    amount =
      value(head.out) ||
      (/cr/i.test(cells[head.kind] || "") ? 0 : head.out < 0 ? value(head.amount) : 0);
    const income = value(head.in) || (/cr/i.test(cells[head.kind] || "") ? value(head.amount) : 0);
    if (income) {
      credit += income;
      continue;
    }
    text = head.text >= 0 ? cells[head.text] : line;
  } else {
    const bare = plain(line).replace(/\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/g, " ");
    amount = amounts(bare).at(-1)?.value ?? 0;
    if (/\bcr\b|credited|salary/.test(bare)) {
      credit += amount;
      continue;
    }
    text = bare;
  }
  if (!(amount > 0)) {
    skipped += 1;
    continue;
  }
  const low2 = text.toLowerCase();
  rows.push({
    day: dates(line)[0] ?? null,
    text: text.replace(/\s+/g, " ").trim().slice(0, 60),
    amount: round(amount),
    head: HEADS.find(([, re]) => re.test(low2))?.[0] ?? "Not sorted",
  });
}
if (rows.length < 3)
  stop(
    "I need the spending lines: paste the bank or UPI statement (date, narration, amount), best three months of it.",
  );

const total = round(rows.reduce((sum, row) => sum + row.amount, 0));
const months = Math.max(1, new Set(rows.map((row) => row.day?.slice(0, 7)).filter(Boolean)).size);
const income =
  number(input.income) ??
  amountFor(lines.length < 3 ? plain(source) : "", /income|salary|kamai/) ??
  (credit ? round(credit / months) : null);
const byHead = [
  ...rows.reduce((map, row) => map.set(row.head, (map.get(row.head) || 0) + row.amount), new Map()),
]
  .map(([name, amount]) => ({
    head: name,
    total: round(amount),
    perMonth: round(amount / months),
    share: `${Math.round((amount / total) * 100)}%`,
  }))
  .sort((a, b) => b.total - a.total);
const sorted = round(byHead.reduce((sum, row) => sum + row.total, 0));

const shop = (text) =>
  text
    .toLowerCase()
    .replace(/upi|imps|neft|pos|ref|txn|payment|to|\d+|[^a-z ]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 2)
    .slice(0, 2)
    .join(" ");
const groups = new Map();
for (const row of rows) {
  const key = shop(row.text);
  if (!key) continue;
  const group = groups.get(key) || {
    name: key,
    times: 0,
    total: 0,
    head: row.head,
    amounts: new Set(),
  };
  group.times += 1;
  group.total += row.amount;
  group.amounts.add(row.amount);
  groups.set(key, group);
}
const leaks = [];
for (const group of groups.values()) {
  if (
    group.head === "Subscriptions" ||
    (group.times >= 2 && group.amounts.size === 1 && months > 1 && !MUST.has(group.head))
  )
    leaks.push({
      what: group.name,
      why: "repeats by itself: keep it only if it was used this month",
      perMonth: round(group.total / months),
    });
  else if (group.head === "Bank charges")
    leaks.push({
      what: group.name,
      why: "a charge that can be avoided",
      perMonth: round(group.total / months),
    });
  else if (!MUST.has(group.head) && group.times / months >= 4)
    leaks.push({
      what: group.name,
      why: `${group.times} times, ${inr(group.total / group.times)} each on average`,
      perMonth: round(group.total / months),
      half: true,
    });
}
leaks.sort((a, b) => b.perMonth - a.perMonth);
const top = leaks.slice(0, 5);
const free = round(
  top.reduce((sum, leak) => sum + (leak.half ? leak.perMonth / 2 : leak.perMonth), 0),
);
const perMonth = round(total / months);
say({
  answer:
    `Spent ${inr(perMonth)} a month over ${months} ${months === 1 ? "month" : "months"}${income ? ` out of ${inr(income)}` : ""}; the largest heads are ${byHead
      .slice(0, 3)
      .map((row) => `${row.head} ${inr(row.perMonth)}`)
      .join(", ")}. ` +
    (top.length
      ? `${top.length} leaks found: stopping the repeats and halving the habits frees about ${inr(free)} a month.`
      : "No clear leak: the money goes to large planned heads."),
  perMonth,
  months,
  total,
  heads: byHead,
  leaks: top.map(({ half, ...leak }) => leak),
  couldFreePerMonth: free,
  check: {
    sumOfHeads: sorted,
    sumOfLines: total,
    ties: Math.abs(sorted - total) < 0.5,
    linesRead: rows.length,
    linesSkipped: skipped,
  },
  ...(income
    ? {
        savedNow: round(income - perMonth),
        needsShare: `${Math.round((byHead.filter((row) => MUST.has(row.head) && row.head !== "Savings").reduce((s, r) => s + r.perMonth, 0) / income) * 100)}% of income`,
      }
    : {}),
});
