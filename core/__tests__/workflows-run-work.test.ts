// @vitest-environment jsdom
/** The shipped workflows about meetings, mail, study, research, the building site and home, each run end to end. */
import { expect, vi } from "vitest";
import { hasManagedPython } from "./helpers/environment";
import { runCases, type WorkflowCase } from "./helpers/workflow-cases";
import type { WorkflowBench } from "./helpers/workflow-bench";

const TASKS = "tools/productivity/task-planner";
const CARDS = "tools/knowledge/study-cards";
const texts = (result: { notices: { title: string; text: string }[] }) =>
  result.notices.map((notice) => `${notice.title}\n${notice.text}`).join("\n\n");
const tasks = async (bench: WorkflowBench, text: string) =>
  (await bench.tool(`${TASKS}#list_tasks`, { filter: "all", text })).tasks as {
    title: string;
    due: string;
    list: string;
    done: boolean;
  }[];
const reminders = async (bench: WorkflowBench) =>
  ((await bench.tool("tools/time/reminders#list")).items as { text: string; dueAt: number }[]).map(
    (item) => `${item.text} | ${new Date(item.dueAt).toDateString()}`,
  );
const doc = (bench: WorkflowBench, name: string) => JSON.parse(bench.read(name));
const words = (value: unknown) => JSON.stringify(value);
const json = (value: unknown) => () => JSON.stringify(value);
const web = "tools/browser/web";
const PDF = "tools/documents/pdf-studio#page_text";
const RSS = (titles: string[]) => () => ({
  ok: true,
  items: titles.map((title) => ({ title, link: `https://news.example/${title.length}` })),
  answer: titles.join("\n"),
});

const CASES: WorkflowCase[] = [
  {
    id: "meeting-pack",
    setup: async (bench) => {
      bench.services = [
        {
          id: "google-calendar",
          name: "Google Calendar",
          actions: { today: () => ["10:00 Review with Asha"] },
        },
      ];
      await bench.tool(`${TASKS}#add_task`, { text: "Send Asha the price list" });
      await bench.tool("tools/productivity/notes-memory#note_add", {
        title: "Asha",
        text: "Asha wants 5 % off",
      });
      await bench.tool("tools/productivity/contacts#add", { name: "Asha", phone: "9812345678" });
    },
    run: { inputs: { title: "Asha" } },
    breaks: "productivity/task-planner#list_tasks",
    without: /Open tasks: none/,
    check: (result) => {
      expect(texts(result)).toMatch(
        /10:00 Review with Asha[\s\S]*5 % off[\s\S]*Send Asha the price list/,
      );
      expect(texts(result)).not.toContain("9812345678");
    },
  },
  {
    id: "recording-to-minutes",
    setup: (bench) => {
      bench.file("Recordings/call.m4a");
      bench.fakes["tools/media/media-studio#probe"] = () => ({ ok: true, duration_seconds: 61 });
      bench.fakes["tools/media/media-studio#transcribe"] = () => ({
        ok: true,
        text: "We agree on 40 lakh. Asha sends the drawings.",
      });
    },
    think: (_prompt, localOnly) =>
      JSON.stringify({
        summary: localOnly ? "Price agreed." : "CLOUD",
        decisions: ["40 lakh"],
        tasks: ["Asha sends the drawings"],
      }),
    run: {
      inputs: { file: "Recordings/call.m4a" },
      answers: { ok: { title: "Block B", tasks: true } },
    },
    breaks: "media/media-studio#transcribe",
    check: async (_result, bench) => {
      expect(words(doc(bench, "Meetings/2026-12-26 Block B.docx"))).toMatch(
        /Price agreed[\s\S]*40 lakh[\s\S]*We agree on 40 lakh/,
      );
      expect(await tasks(bench, "Asha sends")).toMatchObject([{ list: "Meetings" }]);
      bench.fakes["tools/media/media-studio#transcribe"] = () => ({ ok: true, text: "" });
      const silent = await bench.run("recording-to-minutes", {
        inputs: { file: "Recordings/call.m4a" },
      });
      expect(silent.error).toMatch(/no speech was heard/);
    },
  },
  {
    id: "mail-digest",
    setup: (bench) => {
      bench.services = [
        {
          id: "google-gmail",
          name: "Gmail",
          actions: { search: (args) => [`${args["query"]}: Bank asks for the form`] },
        },
      ];
      bench.fakes["tools/productivity/language-studio#open_mail"] = () => ({ ok: true });
    },
    think: json({
      digest: "Bank: form missing",
      to: "bank@example.org",
      subject: "Form",
      reply: "Attached.",
    }),
    breaks: "productivity/language-studio#open_mail",
    check: async (result, bench) => {
      expect(texts(result)).toMatch(/Bank: form missing/);
      expect(bench.calls.at(-1)).toMatchObject({
        args: { to: "bank@example.org", body: "Attached." },
      });
      expect(result.step("outlook")).toMatchObject({ skipped: true, hint: { kind: "connect" } });
      bench.services = [];
      expect((await bench.run("mail-digest")).summary).toMatch(/Connect Gmail or Outlook/);
    },
  },
  {
    id: "study-daily",
    setup: async (bench) => {
      await bench.tool(`${CARDS}#make_deck`, {
        name: "Bio",
        cards: [
          { front: "Osmosis", back: "water moves" },
          { front: "Mitosis", back: "cells divide" },
        ],
      });
    },
    run: { answers: { grades: { g1: "good", g2: "again" } } },
    breaks: "knowledge/study-cards#due_today",
    check: async (result, bench) => {
      expect(result.value("progress")).toMatchObject({ cards: 2, seen: 2, reviewedToday: 2 });
      vi.setSystemTime(new Date(2026, 11, 26, 9, 1));
      const due = await bench.tool(`${CARDS}#due_today`);
      expect(due.count).toBeLessThan(2);
      expect((await bench.run("study-daily", { answers: { grades: { g1: "easy" } } })).ok).toBe(
        true,
      );
    },
  },
  {
    id: "chapter-revision-kit",
    setup: (bench) => {
      bench.file("cells.pdf");
      bench.fakes[PDF] = () => ({
        ok: true,
        text: "Osmosis is the movement of water. Mitosis is cell division.",
      });
    },
    run: { inputs: { file: "cells.pdf", subject: "Cells" } },
    think: () => "Water moves; cells divide.",
    breaks: "documents/pdf-studio#page_text",
    check: async (result, bench) => {
      expect(words(doc(bench, "Study/Cells 2026-12-26.docx"))).toContain(
        "Water moves; cells divide.",
      );
      const { decks } = await bench.tool(`${CARDS}#decks`);
      expect(decks).toContainEqual(expect.objectContaining({ name: "Cells 2026-12-26", cards: 2 }));
      expect(texts(result)).toMatch(/Quiz|1\./);
      await bench.undo(result.runId);
      expect(words(await bench.tool(`${CARDS}#decks`))).not.toContain("Cells 2026");
      bench.fakes[PDF] = () => ({ ok: true, text: "" });
      expect(
        (
          await bench.run("chapter-revision-kit", {
            inputs: { file: "cells.pdf", subject: "Cells" },
          })
        ).error,
      ).toMatch(/may be a scan/);
    },
  },
  {
    id: "exam-countdown",
    run: { inputs: { exam: "Physics", date: "2027-03-10", chapters: 22 } },
    breaks: "math/math-units#evaluate",
    check: async (result, bench) => {
      // 74 days are 10 whole weeks: 22 chapters make 3 a week.
      expect([result.value("days").days, result.value("week").value]).toEqual([74, 3]);
      expect(await tasks(bench, "Study 3 chapter")).toMatchObject([
        { list: "Study", due: expect.stringMatching(/27 Dec 20:00/) },
      ]);
      const past = await bench.run("exam-countdown", {
        inputs: { exam: "Physics", date: "2026-03-10", chapters: 2 },
      });
      expect(past.summary).toMatch(/was on 2026-03-10/);
      expect(
        (await bench.run("exam-countdown", { inputs: { exam: "Physics" } })).needsInput?.map(
          (row) => row.name,
        ),
      ).toEqual(["date", "chapters"]);
      expect(
        (await bench.run("exam-countdown", { inputs: { exam: "P", date: "soon", chapters: 2 } }))
          .error,
      ).toMatch(/must be a date/);
    },
  },
  {
    id: "research-brief",
    setup: (bench) => {
      bench.fakes[`${web}#research`] = () => ({
        ok: true,
        text: "Heat pumps save 30 % (https://a.example)",
      });
    },
    think: (prompt) => (prompt.startsWith("Check") ? "Checked: 30 % (one source)" : "Draft: 30 %"),
    run: { inputs: { topic: "heat pumps" } },
    breaks: "browser/web#research",
    check: (result, bench) => {
      expect(result.step("papers")).toMatchObject({ skipped: true });
      expect(words(doc(bench, "Research/2026-12-26 brief.docx"))).toMatch(
        /Checked: 30 %[\s\S]*https:\/\/a.example/,
      );
    },
  },
  {
    id: "topic-watch",
    setup: (bench) =>
      void (bench.fakes["tools/knowledge/news-feeds#headlines"] = RSS(["Subsidy raised"])),
    run: { inputs: { topic: "solar" } },
    breaks: "knowledge/news-feeds#headlines",
    check: async (result, bench) => {
      expect(texts(result)).toMatch(/where it stands\nSubsidy raised/);
      vi.setSystemTime(new Date(2026, 11, 27, 8));
      const same = await bench.run("topic-watch", { inputs: { topic: "solar" } });
      expect([same.ok, same.notices]).toEqual([true, []]);
      vi.setSystemTime(new Date(2026, 11, 28, 8));
      bench.fakes["tools/knowledge/news-feeds#headlines"] = RSS([
        "Subsidy raised",
        "Panels cheaper",
      ]);
      const news = await bench.run("topic-watch", { inputs: { topic: "solar" } });
      expect(news.notices.map((notice) => notice.text)).toEqual([
        expect.stringMatching(/^Panels cheaper\nhttps/),
      ]);
    },
  },
  {
    id: "video-publish-kit",
    setup: (bench) => {
      bench.file("Exports/vlog.mp4");
      Object.assign(bench.fakes, {
        "tools/media/creator-kit#upload_check": () => ({ ok: true, answer: "Ready for YouTube." }),
        "tools/media/av-studio#subtitles": () => ({
          ok: true,
          out: bench.file("Exports/vlog.srt", "1\nTea is great"),
          cues: 1,
        }),
        "tools/media/creator-kit#best_frames": () => ({ ok: true, answer: "3 frames" }),
        "tools/media/creator-kit#vertical_clip": (args: Record<string, unknown>) => ({
          ok: true,
          out: `clip to ${args["end"]}`,
        }),
      });
    },
    think: (prompt) => `Title: ${/Tea is great/.exec(prompt)![0]}`,
    run: { inputs: { file: "Exports/vlog.mp4" } },
    breaks: "media/creator-kit#upload_check",
    check: async (_result, bench) => {
      expect(words(doc(bench, "Exports/2026-12-26 publish kit.docx"))).toMatch(
        /Ready for YouTube[\s\S]*Title: Tea is great[\s\S]*clip to 0:45/,
      );
      bench.fakes["tools/media/av-studio#subtitles"] = () => new Error("No speech was heard");
      const mute = await bench.run("video-publish-kit", { inputs: { file: "Exports/vlog.mp4" } });
      expect(mute.ok).toBe(true);
      expect(words(doc(bench, "Exports/2026-12-26 publish kit.docx"))).toMatch(
        /No speech was found/,
      );
    },
  },
  {
    id: "trip-pack",
    setup: (bench) => {
      bench.fakes["tools/knowledge/weather#forecast"] = () => ({ ok: true, answer: "11 to 24 °C" });
    },
    run: { inputs: { to: "Udaipur", start: "2027-01-02" } },
    think: () => "Jacket, ID card",
    breaks: "documents/documents#make",
    check: async (result, bench) => {
      expect(texts(result)).toMatch(/Udaipur, in 7 days\n11 to 24/);
      expect(words(doc(bench, "Trips/2027-01-02 Udaipur.docx"))).toMatch(
        /route could not be read[\s\S]*Jacket, ID card/,
      );
      const past = await bench.run("trip-pack", { inputs: { to: "Udaipur", start: "2026-01-02" } });
      expect(past.summary).toMatch(/2026-01-02 is over/);
    },
  },
  {
    id: "site-daily-report",
    run: {
      inputs: { site: "Block B" },
      answers: { day: { labour: 26, work: "Slab cast", material: "120 bags of cement" } },
    },
    breaks: "documents/documents#make",
    check: async (result, bench) => {
      const report = doc(bench, "Site reports/2026-12-26 Block B.docx");
      expect(report.blocks[0].rows).toContainEqual(["Workers", 26]);
      expect(words(report)).toMatch(/Slab cast[\s\S]*120 bags of cement[\s\S]*None noted/);
      expect(texts(result)).toMatch(/26 workers/);
      const none = await bench.run("site-daily-report", {
        inputs: { site: "Block B" },
        answers: { day: { work: "x" } },
      });
      expect(none.error).toMatch(/Workers on site is empty/);
    },
  },
  {
    id: "safety-checklist-chain",
    run: {
      inputs: { site: "Block B" },
      answers: { look: { scaffold: "Not right", note: "Loose board" } },
    },
    breaks: "documents/documents#make",
    check: async (_result, bench) => {
      const record = doc(bench, "Site reports/2026-12-26 Block B safety.docx");
      expect(record.blocks[0].rows).toContainEqual(["Scaffold", "Not right"]);
      expect((await tasks(bench, "Safety at Block B")).map((row) => row.title)).toEqual([
        "Safety at Block B: Tie the scaffold",
      ]);
    },
  },
  {
    id: "construction-weekly-pack",
    setup: (bench) => {
      bench.file("documents/RA bill 4.pdf");
      vi.setSystemTime(new Date());
    },
    breaks: "documents/documents#make",
    check: (result) => {
      expect(texts(result)).toMatch(/RA bills \d+, work orders 0/);
    },
  },
  {
    id: "tender-check",
    setup: (bench) => {
      bench.file("Tenders/nit.pdf");
      bench.fakes[PDF] = () => ({ ok: true, text: "Last date 12.01.2027. EMD Rs 1,20,000." });
    },
    think: (prompt) =>
      prompt.startsWith("Check")
        ? "Both stand on page 1."
        : JSON.stringify({
            summary: "Road work",
            lastDate: "2027-01-12",
            emd: "1,20,000",
            value: "",
            eligibility: "3 similar works",
            questions: ["Enough cash?"],
          }),
    run: { inputs: { file: "Tenders/nit.pdf" }, answers: { ok: { remind: true } } },
    breaks: "documents/pdf-studio#page_text",
    check: async (result, bench) => {
      expect(texts(result)).toMatch(
        /last date 2027-01-12[\s\S]*EMD: 1,20,000\nValue: not found[\s\S]*Both stand on page 1/,
      );
      expect(await reminders(bench)).toContain(
        "Tender closes on 2027-01-12: Tenders/nit.pdf | Mon Jan 11 2027",
      );
      const late = await bench.run("tender-check", {
        inputs: { file: "Tenders/nit.pdf" },
        answers: { ok: { remind: true, last: "2026-12-26" } },
      });
      expect(texts(late)).toMatch(/too close for a reminder/);
    },
  },
  {
    id: "fraud-first-hour",
    run: { answers: { facts: { amount: 25000, how: "A caller asked for a code", bank: "SBI" } } },
    setup: (bench) =>
      void (bench.fakes["tools/automation/clipboard-manager#write"] = () => ({ ok: true })),
    breaks: "filesystem/files#mkdir",
    check: async (result, bench) => {
      expect(result.notices[0]!.text).toMatch(/Call 1930/);
      expect(words(doc(bench, "Fraud proof 2026-12-26/Complaint.docx"))).toMatch(
        /₹25000 was taken from my account at SBI[\s\S]*not known yet/,
      );
      expect(
        bench.calls.find((call) => call.ref.endsWith("clipboard-manager#write"))!.args["text"],
      ).toMatch(/A caller asked/);
      expect((await reminders(bench)).join()).toMatch(/Fraud complaint.*Sun Dec 27 2026/);
    },
  },
  {
    id: "career-prep-chain",
    setup: (bench) => {
      bench.file("cv.md", "Built two bridges.");
      bench.fakes[`${web}#extract_text`] = () => ({ ok: true, text: "We want a bridge engineer." });
    },
    think: (_prompt, localOnly) =>
      JSON.stringify({
        letter: localOnly ? "I built two bridges." : "CLOUD",
        questions: ["Which bridge?"],
        gaps: [],
      }),
    run: { inputs: { job: "https://jobs.example/1", cv: "cv.md" } },
    breaks: "browser/web#extract_text",
    check: async (_result, bench) => {
      expect(words(doc(bench, "Applications/2026-12-26 application.docx"))).toMatch(
        /I built two bridges[\s\S]*Which bridge/,
      );
      bench.think = null;
      const none = await bench.run("career-prep-chain", {
        inputs: { job: "https://jobs.example/1", cv: "cv.md" },
      });
      expect(none.summary).toMatch(/no letter was written/);
    },
  },
  {
    id: "meal-week-plan",
    think: json({ plan: "Mon: dal, rice", groceries: ["dal 1 kg", "rice 2 kg"] }),
    breaks: "documents/documents#make",
    check: async (_result, bench) => {
      expect(words(doc(bench, "Home/Meals 2026-12-26.docx"))).toMatch(
        /Mon: dal, rice[\s\S]*rice 2 kg/,
      );
      expect(await tasks(bench, "Buy the groceries")).toHaveLength(1);
      bench.think = null;
      expect((await bench.run("meal-week-plan")).summary).toMatch(/there is no plan/);
    },
  },
  {
    id: "focus-block-start",
    setup: async (bench) =>
      void (await bench.tool(`${TASKS}#add_task`, { text: "Finish the BOQ" })),
    run: { inputs: { goal: "Finish the BOQ", minutes: 25 }, answers: { end: { done: true } } },
    breaks: "time/timers#timer",
    check: async (result, bench) => {
      expect(result.value("timer").endsAt).toBe(new Date(2026, 11, 26, 9, 25).toISOString());
      expect(await tasks(bench, "Finish the BOQ")).toMatchObject([{ done: true }]);
      await bench.run("focus-block-start", {
        inputs: { goal: "Write the offer" },
        answers: { end: { done: false, next: "Offer: check the rates" } },
      });
      expect(await tasks(bench, "Offer: check the rates")).toHaveLength(1);
    },
  },
  {
    id: "action-item-harvest",
    think: json({ summary: "", tasks: ["Asha sends the rates by Friday", "Call the vendor"] }),
    run: { inputs: { text: "Asha sends the rates by Friday. I call the vendor." } },
    breaks: "productivity/task-planner#add_task",
    check: async (_result, bench) => {
      expect(await tasks(bench, "Call the vendor")).toHaveLength(1);
      expect((await bench.run("action-item-harvest")).summary).toMatch(
        /Nothing to read|Give me the text/,
      );
      bench.file("meeting.txt", "Nothing to do.");
      bench.think = json({ summary: "No task in it", tasks: [] });
      const none = await bench.run("action-item-harvest", { inputs: { file: "meeting.txt" } });
      expect([none.ok, none.step("ok")]).toEqual([true, undefined]);
    },
  },
  {
    id: "sunday-planning-chain",
    run: { answers: { goals: { g1: "Close the GST month" } } },
    breaks: "productivity/task-planner#list_tasks",
    check: async (result, bench) => {
      expect(texts(result)).toMatch(/calendar not connected[\s\S]*Reminders open: \d+/);
      // Without FRIDAY's Python the holidays cannot be looked up: the card says so and shows all the rest.
      expect(texts(result)).toMatch(
        hasManagedPython("holidays") ? /Republic Day/ : /Reminders open: \d+\nHolidays: not known/,
      );
      expect(await tasks(bench, "Close the GST month")).toMatchObject([
        { list: "Goals", due: expect.stringMatching(/1 Jan 18:00/) },
      ]);
    },
  },
];

runCases("workflows of work, study, the site and home", CASES);
