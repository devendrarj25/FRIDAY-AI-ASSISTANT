// @vitest-environment jsdom
/** The shipped workflows about the day, money, business and papers, each run end to end on real files and real books. */
import { expect, vi } from "vitest";
import { runCases, type WorkflowCase } from "./helpers/workflow-cases";
import type { WorkflowBench } from "./helpers/workflow-bench";

const MONEY = "tools/productivity/money-desk";
const TASKS = "tools/productivity/task-planner";
const tasks = async (bench: WorkflowBench, text = "") =>
  (await bench.tool(`${TASKS}#list_tasks`, { filter: "all", ...(text ? { text } : {}) })).tasks as {
    title: string;
    due: string;
    list: string;
  }[];
const spent = async (bench: WorkflowBench, query: string) =>
  (await bench.tool(`${MONEY}#search_entries`, { query })).entries as {
    amount: number;
    payee: string;
  }[];
const texts = (result: { notices: { title: string; text: string }[] }) =>
  result.notices.map((notice) => `${notice.title}\n${notice.text}`).join("\n\n");
/** A day so many days from this PC's real one: a plugin runs in a worker of its own, which the test clock does not reach. */
const daysOn = (days: number) => {
  const now = new Date(vi.getRealSystemTime());
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  const two = (part: number) => String(part).padStart(2, "0");
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
};
const BILL = "Tax Invoice No. ST-88\nSharma Traders\nGSTIN 27AAPFU0939F1ZV\nTotal 11,800.00";

const CASES: WorkflowCase[] = [
  {
    id: "morning-briefing",
    setup: async (bench) => {
      await bench.tool(`${TASKS}#add_task`, { text: "Call the bank", dueAt: "2026-12-26 18:00" });
      await bench.tool("plugins/core/bill-radar#add_bill", {
        name: "Internet",
        amount: 999,
        due: "2026-12-28",
      });
    },
    think: (prompt) =>
      `Card of ${/Date: (.+)/.exec(prompt)![1]}: ${/Bills: (.+)/.exec(prompt)![1]}`,
    breaks: "productivity/task-planner#plan_day",
    without: /Tasks: could not be read|the test broke it/,
    check: (result) => {
      expect(result.value("plan").answer).toContain("Call the bank");
      expect(texts(result)).toMatch(/Card of Saturday 2026-12-26: .*Internet/);
      // The internet is not there: said, not invented.
      expect(result.step("news")).toMatchObject({ skipped: true });
    },
  },
  {
    id: "evening-wrapup",
    setup: async (bench) => {
      await bench.tool(`${TASKS}#add_task`, { text: "Pay the plumber", dueAt: "2026-12-26 19:00" });
    },
    breaks: "productivity/task-planner#list_tasks",
    check: async (result, bench) => {
      expect(texts(result)).toContain("Pay the plumber");
      // Every open task of today is tomorrow's now.
      expect((await bench.tool(`${TASKS}#list_tasks`, { filter: "today" })).count).toBe(0);
      expect((await tasks(bench, "Pay the plumber"))[0]!.due).toMatch(/27 Dec 10:00/);
    },
  },
  {
    id: "weekly-life-review",
    setup: async (bench) => {
      await bench.tool(`${MONEY}#add_expense`, { text: "640 groceries", day: "2026-12-24" });
    },
    think: (prompt, localOnly) =>
      `${localOnly ? "local" : "CLOUD"} review: ${/spent ₹\d+/.exec(prompt)?.[0] ?? "nothing"}`,
    breaks: "productivity/task-planner#week_review",
    check: async (result, bench) => {
      const kept = await bench.tool("tools/productivity/notes-memory#recall", { query: "review" });
      // His money is read by the model of this PC only.
      expect(kept.items.at(-1)).toMatchObject({
        title: "Week review 2026-12-26",
        text: "local review: spent ₹640",
      });
      expect(texts(result)).not.toContain("640");
    },
  },
  {
    id: "monthly-bills",
    setup: async (bench) => {
      await bench.tool(`${MONEY}#add_expense`, {
        text: "1610 Electricity bill",
        day: "2026-11-06",
      });
    },
    run: { inputs: { upi: "power@upi" }, answers: { due: { amount: 1840 } } },
    breaks: "productivity/money-desk#upi_request_qr",
    check: async (result, bench) => {
      expect(result.value("last").entries[0].amount).toBe(1610);
      expect(result.value("code").link).toContain("am=1840.00");
      expect((await spent(bench, "Electricity")).map((row) => row.amount).sort()).toEqual([
        1610, 1840,
      ]);
      // Undo takes the entry out again.
      expect((await bench.undo(result.runId)).error).toBeUndefined();
      expect(await spent(bench, "Electricity")).toHaveLength(1);
      const unpaid = await bench.run("monthly-bills", {
        answers: { due: { amount: 5 }, paid: { answer: false } },
      });
      expect(texts(unpaid)).toMatch(/still open[\s\S]*Nothing was noted/);
      expect(await spent(bench, "Electricity")).toHaveLength(1);
    },
  },
  {
    id: "due-date-guard",
    setup: async (bench) => {
      for (const [name, due] of [
        ["EMI Bajaj", daysOn(2)],
        ["Card HDFC", daysOn(4)],
      ])
        await bench.tool("plugins/core/bill-radar#add_bill", { name, amount: 7000, due });
    },
    breaks: "plugins/core/bill-radar#bills_due",
    check: (result) => {
      // Two days before: said. Four days before is no day to speak up.
      expect(texts(result)).toContain(`EMI Bajaj: 2 day(s) left\n₹7000, due ${daysOn(2)}`);
      expect(texts(result)).not.toContain("Card HDFC");
    },
  },
  {
    id: "statement-import",
    setup: (bench) =>
      void bench.file(
        "Statements/hdfc.csv",
        "Date,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance\n01/12/26,UPI-SWIGGY,450.00,,9550.00\n03/12/26,NEFT ACME,,50000.00,59550.00\n05/12/26,ACH EMI,7000.00,,52550.00\n",
      ),
    run: { inputs: { file: "Statements/hdfc.csv" } },
    breaks: "productivity/money-desk#import_preview",
    check: async (result, bench) => {
      expect(result.value("look")).toMatchObject({ count: 3, spent: 7450, received: 50000 });
      expect(result.value("add")).toMatchObject({ added: 3, duplicates: 0 });
      const again = await bench.run("statement-import", {
        inputs: { file: "Statements/hdfc.csv" },
      });
      expect(again.value("add")).toMatchObject({ added: 0, duplicates: 3 });
      expect((await bench.run("statement-import")).needsInput?.map((row) => row.name)).toEqual([
        "file",
      ]);
    },
  },
  {
    id: "month-end-hisab-close",
    breaks: "productivity/money-desk#udhaar_balance",
    check: async (result, bench) => {
      const month = await bench.tool(`${MONEY}#summary`, { period: "month" });
      expect(bench.read("exports/hisab-2026-12-01.csv").trim().split(/\r?\n/)).toHaveLength(
        month.count + 1,
      );
      const sheet = JSON.parse(bench.read("exports/Hisab 2026-12-01 to 2026-12-26.docx"));
      expect(sheet.blocks[1].text).toBe(month.answer);
      expect(result.steps.every((step) => step.ok)).toBe(true);
    },
  },
  {
    id: "udhaar-follow-up",
    setup: async (bench) => {
      for (const [person, amount, direction] of [
        ["Ravi", 500, "lent"],
        ["Meera", 300, "lent"],
        ["Karan", 200, "borrowed"],
      ])
        await bench.tool(`${MONEY}#udhaar_add`, { person, amount, direction }).catch(() => null);
      await bench.tool("tools/productivity/contacts#add", { name: "Ravi", phone: "9812345678" });
    },
    run: { inputs: { language: "Hinglish" } },
    breaks: "productivity/contacts#find",
    check: (result, bench) => {
      const drafts = bench.calls.filter((call) => call.ref.endsWith("#draft_whatsapp"));
      expect(drafts.map((call) => call.args["name"])).toEqual(["Ravi"]);
      expect(drafts[0]!.args["message"]).toMatch(/^Namaste Ravi ji, .*₹500 baaki/);
      // Meera has no number: told, not guessed. Karan is owed, so he gets nothing.
      expect(result.step("unknown")).toBeTruthy();
      expect(JSON.stringify(drafts)).not.toContain("Karan");
    },
  },
  {
    id: "fund-report",
    setup: (bench) => {
      bench.fakes["tools/data/mutual-funds#holdings_value"] = () => ({
        ok: true,
        answer: "Your mutual funds are worth ₹1,24,300.",
      });
      bench.fakes["tools/data/mutual-funds#returns"] = (args) => ({
        ok: true,
        answer: `${args["fund"]}: 11 % a year`,
      });
    },
    run: { inputs: { fund: "Index Fund" } },
    breaks: "data/mutual-funds#holdings_value",
    check: async (result, bench) => {
      // His own figures stay out of the notice; the run shows them.
      expect(result.value("tell").text).toContain("1,24,300");
      expect(texts(result)).toMatch(/private/);
      expect(texts(result)).toContain("Index Fund: 11 % a year");
      bench.fakes = {};
      const none = await bench.run("fund-report");
      expect(none.error).toMatch(/No mutual fund holdings are saved yet/);
    },
  },
  {
    id: "gst-return-calendar",
    setup: async (bench) => {
      await bench
        .tool(`${MONEY}#invoice_register`, {
          op: "add",
          number: "INV-7",
          customer: "Acme",
          amount: 11800,
          gstRate: 18,
          gstIncluded: true,
          day: "2026-11-10",
          dueDate: "2026-11-20",
          sent: true,
        })
        .catch(() => null);
      vi.setSystemTime(new Date(2026, 11, 7, 10, 0));
    },
    breaks: "productivity/task-planner#list_tasks",
    check: async (result, bench) => {
      expect(texts(result)).toMatch(
        /GSTR-1: by 2026-12-11[\s\S]*FY 2026-27[\s\S]*GSTR-3B and the tax: by 2026-12-20/,
      );
      expect((await tasks(bench, "(2026-12)")).map((row) => `${row.title} ${row.due}`)).toEqual([
        "GSTR-1 (2026-12) Fri 11 Dec 18:00",
        "GSTR-3B and the tax (2026-12) Sun 20 Dec 18:00",
        "GSTR-9 of the past year (above ₹2 crore of turnover) (2026-12) Thu 31 Dec 18:00",
      ]);
      // A second look adds no second task.
      await bench.run("gst-return-calendar");
      expect(await tasks(bench, "(2026-12)")).toHaveLength(3);
      const dates = async (filer: string, now: Date) => {
        vi.setSystemTime(now);
        const ran = await bench.run("gst-return-calendar", { inputs: { filer }, preview: true });
        return ran.steps
          .filter((step) => step.id === "say")
          .map((step) => step.detail.replace("It tells you: ", ""));
      };
      const jan = new Date(2027, 0, 7);
      expect((await dates("Quarterly, 24th states", jan)).join()).toMatch(
        /GSTR-1 of the quarter: by 2027-01-13.*GSTR-3B of the quarter: by 2027-01-24/,
      );
      expect((await dates("Quarterly, 22nd states", new Date(2027, 1, 7))).join()).toMatch(
        /^PMT-06 tax payment: by 2027-02-25/,
      );
      expect((await dates("Composition", jan)).join()).toMatch(
        /^ ?CMP-08 of the quarter: by 2027-01-18/,
      );
      expect((await dates("Composition", new Date(2026, 5, 7))).join()).toMatch(
        /^GSTR-4 of the past year: by 2026-06-30/,
      );
      // After the table ends it gives no date.
      vi.setSystemTime(new Date(2027, 3, 7));
      const after = await bench.run("gst-return-calendar");
      expect(after).toMatchObject({
        state: "partly",
        notices: [{ text: expect.stringMatching(/FY 2026-27 only/) }],
      });
    },
  },
  {
    id: "advance-tax-quarter",
    setup: () => void vi.setSystemTime(new Date(2026, 11, 1, 10, 0)),
    run: { answers: { year: { income: 2_000_000 } } },
    breaks: "math/math-units#evaluate",
    check: async (result, bench) => {
      // Worked out by hand: 20,000 + 40,000 + 60,000 + 80,000 = 2,00,000, and 4 % cess.
      expect(result.value("tax").value).toBe(208_000);
      expect(result.value("pay").value).toBe(156_000);
      expect(texts(result)).toMatch(/by 2026-12-15: ₹156000[\s\S]*tax year 2026-27/);
      expect((await tasks(bench, "Advance tax"))[0]!.due).toMatch(/15 Dec 12:00/);
      const taxOf = async (income: number) =>
        (await bench.run("advance-tax-quarter", { inputs: { income } })).value("tax").value;
      const byHand = (income: number) => {
        const slabs = [
          [0, 4e5, 0],
          [4e5, 8e5, 5],
          [8e5, 12e5, 10],
          [12e5, 16e5, 15],
          [16e5, 20e5, 20],
          [20e5, 24e5, 25],
          [24e5, Infinity, 30],
        ];
        const tax = slabs.reduce(
          (sum, [from, to, rate]) =>
            sum + (Math.max(0, Math.min(income, to!) - from!) * rate!) / 100,
          0,
        );
        return Math.round((income <= 12e5 ? 0 : Math.min(tax, income - 12e5)) * 1.04);
      };
      for (const income of [900_000, 1_200_000, 1_210_000, 1_275_000, 1_700_000, 3_150_000])
        expect([income, await taxOf(income)]).toEqual([income, byHand(income)]);
      const less = await bench.run("advance-tax-quarter", {
        inputs: { income: 2_000_000, paid: 100_000 },
      });
      expect(less.value("pay").value).toBe(56_000);
      const once = await bench.run("advance-tax-quarter", {
        inputs: { income: 2_000_000, kind: "Presumptive" },
      });
      expect(once.step("pay")).toBeUndefined();
      expect(texts(once)).toMatch(/by 2027-03-15: about ₹208000[\s\S]*Nothing is due this month/);
      const small = await bench.run("advance-tax-quarter", { inputs: { income: 1_200_000 } });
      expect(small.summary).toMatch(/no advance tax is due/);
      expect(
        (await bench.run("advance-tax-quarter", { inputs: { income: "lots" } })).error,
      ).toMatch(/must be a number/);
    },
  },
  {
    id: "tax-papers-folder",
    setup: (bench) => {
      bench.file("documents/Form 16 2026.pdf", "sixteen");
      bench.file("documents/rent receipt april.pdf", "rent");
      bench.file("documents/Form 130 Acme.pdf", "one thirty");
    },
    run: { inputs: { year: "2026" } },
    breaks: "filesystem/files#mkdir",
    check: (result, bench) => {
      expect(texts(result)).toMatch(
        /Salary paper: Form 16 2026.pdf\nAIS \(from incometax.gov.in\): missing/,
      );
      expect(bench.read("Tax papers 2026/Form 16 2026.pdf")).toBe("sixteen");
      expect(bench.read("Tax papers 2026/rent receipt april.pdf")).toBe("rent");
      expect(bench.read("Tax papers 2026/Form 130 Acme.pdf")).toBe("one thirty");
      expect(bench.has("documents/Form 16 2026.pdf")).toBe(true);
    },
  },
  {
    id: "invoice-to-register",
    setup: (bench) => {
      bench.file("Bills/scan1.pdf", "%PDF");
      bench.fakes["tools/documents/pdf-studio#page_text"] = () => ({ ok: true, text: BILL });
    },
    think: (_prompt, localOnly) =>
      JSON.stringify({
        vendor: localOnly ? "Sharma Traders" : "CLOUD",
        number: "ST-88",
        gstin: "27AAPFU0939F1ZV",
        total: 11800,
        date: "2026-12-20",
      }),
    run: {
      inputs: { file: "Bills/scan1.pdf" },
      answers: { check: { vendor: "Sharma Traders", short: "Sharma" } },
    },
    breaks: "productivity/money-desk#add_expense",
    check: async (result, bench) => {
      expect(result.value("gst")).toMatchObject({ valid: true, state: "Maharashtra" });
      expect((await spent(bench, "Sharma"))[0]).toMatchObject({
        amount: 11800,
        // The day of the bill, not the day it was read.
        date: "2026-12-20",
      });
      const filed = "Bills/2026-12/2026-12 Sharma 11800.pdf";
      expect([bench.has(filed), bench.has("Bills/scan1.pdf")]).toEqual([true, false]);
      expect((await bench.undo(result.runId)).error).toBeUndefined();
      expect([bench.has(filed), bench.has("Bills/scan1.pdf")]).toEqual([false, true]);
      expect(await spent(bench, "Sharma")).toEqual([]);
      // Without a model nothing is made up: the owner gives the total himself.
      bench.think = null;
      const alone = await bench.run("invoice-to-register", {
        inputs: { file: "Bills/scan1.pdf" },
        answers: { check: { vendor: "Sharma Traders", short: "Sharma" } },
      });
      expect(alone).toMatchObject({
        ok: false,
        state: "waiting",
        error: expect.stringMatching(/Total in rupees is empty/),
      });
    },
  },
  {
    id: "document-expiry",
    setup: async (bench) => {
      await bench.tool("tools/productivity/notes-memory#note_add", {
        title: "Car",
        text: "Car insurance expires on 2027-02-10",
      });
    },
    think: () =>
      JSON.stringify({
        summary: "Car insurance 2027-02-10",
        items: [
          { what: "Car insurance", date: "2027-02-10" },
          { what: "PUC", date: "2027-01-05" },
        ],
      }),
    breaks: "time/reminders#list",
    check: async (result, bench) => {
      const { items } = await bench.tool("tools/time/reminders#list");
      const mine = items.map((item: { text: string; dueAt: number }) => [
        item.text,
        new Date(item.dueAt).toDateString(),
      ]);
      expect(mine).toContainEqual(["Car insurance ends on 2027-02-10", "Mon Jan 11 2027"]);
      expect(mine).toContainEqual(["PUC ends on 2027-01-05", "Sun Dec 27 2026"]);
    },
  },
  {
    id: "downloads-auto-sort",
    setup: (bench) => {
      bench.file("downloads/plan.pdf", "%PDF-1.4");
      bench.fakes["tools/filesystem/files#identify"] = () => ({ ok: true, kind: "pdf" });
    },
    run: { inputs: { file: "downloads/plan.pdf" } },
    breaks: "system/file-safety#inspect_file",
    check: async (result, bench) => {
      expect(bench.has("downloads/Documents/plan.pdf")).toBe(true);
      expect(bench.has("downloads/plan.pdf")).toBe(false);
      await bench.undo(result.runId);
      expect(bench.has("downloads/plan.pdf")).toBe(true);
      bench.file("downloads/gift.pdf.exe", "MZ");
      const risky = await bench.run("downloads-auto-sort", {
        inputs: { file: "downloads/gift.pdf.exe" },
      });
      expect(texts(risky)).toMatch(/Do not open gift\.pdf\.exe/);
      expect(bench.has("downloads/gift.pdf.exe")).toBe(true);
      bench.file("downloads/odd.xyz");
      expect(
        texts(await bench.run("downloads-auto-sort", { inputs: { file: "downloads/odd.xyz" } })),
      ).toMatch(/odd\.xyz stays in Downloads[\s\S]*this kind of file \(/);
    },
  },
  {
    id: "follow-up-draft-queue",
    setup: async (bench) => {
      await bench.tool("tools/productivity/contacts#add", { name: "Acme", phone: "9898989898" });
    },
    breaks: "productivity/money-desk#invoice_list",
    check: (_result, bench) => {
      const drafts = bench.calls.filter((call) => call.ref.endsWith("#draft_whatsapp"));
      expect(drafts.map((call) => call.args)).toEqual([
        {
          name: "Acme",
          message: expect.stringMatching(/₹11800 for invoice INV-7 was due on 2026-11-20/),
        },
      ]);
    },
  },
];

runCases("workflows of the day, money and papers", CASES, {
  "productivity/contacts#draft_whatsapp": () => ({ ok: true, answer: "The chat is open." }),
});
