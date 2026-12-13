/**
 * The blind-retry guard keys on the tool risk of the step (write or exec is never replayed unchecked) and only falls
 * back to a keyword list when no risk is known. A crashed, unchecked step that sends mail is not replayed on restart.
 */
import { describe, expect, it } from "vitest";

import { sideEffectRetry } from "../../src/lib/friday/self/run-receipt";
import { TaskGraphEngine, type TaskGraph } from "../../src/lib/friday/self/task-graph";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("sideEffectRetry keeps its old contract", () => {
  it("delete is not retried blind, read is, a checked delete is", () => {
    expect(sideEffectRetry("delete the note", false).retry).toBe(false);
    expect(sideEffectRetry("read the note", false).retry).toBe(true);
    expect(sideEffectRetry("delete the note", true).retry).toBe(true);
  });
});

describe("sideEffectRetry keyed on tool risk", () => {
  it("a mail send is not retried without a check, whatever the risk is unknown", () => {
    const verdict = sideEffectRetry("Send the quarterly mail", false);
    expect(verdict.retry).toBe(false);
    expect(verdict.reason).toMatch(/reconcil/);
  });

  it("the wider keyword fallback covers send, mail, email, move, buy, transfer and install", () => {
    for (const text of [
      "Email the invoice to Rahul",
      "move the folder to the archive",
      "buy the licence",
      "transfer the funds",
      "install the package",
      "send the summary",
    ]) {
      expect(sideEffectRetry(text, false).retry, text).toBe(false);
    }
    expect(sideEffectRetry("summarise the notes", false).retry).toBe(true);
  });

  it.each([
    "Sending the report",
    "Sent",
    "Emails the invoice",
    "moved the folder",
    "deleted the file",
    "pay the bill",
    "remove the backups",
    "Emailed the team",
    "moving the files",
    "deleting the old logs",
    "paid the invoice",
    "removing the cache",
    "buys the licence",
    "bought a licence",
    "transferred the funds",
    "installed the package",
    "uninstalling the tool",
    "Payments are due",
  ])("the inflected side-effect wording %s is not retried blind", (text) => {
    expect(sideEffectRetry(text, false).retry).toBe(false);
  });

  it.each([
    "Summarise the notes",
    "List the files",
    "Check the weather",
    "Search the web",
    "write the notes",
    "Open the payload viewer",
    "read the consent text",
  ])("the plain wording %s is retried", (text) => {
    expect(sideEffectRetry(text, false).retry).toBe(true);
  });

  it.each([
    "Purchase the licence",
    "Purchased a licence",
    "Order the parts",
    "Ordered a pizza",
    "Submit the form",
    "Submitted the report",
    "Post the update",
    "Posted to the forum",
    "Publish the release",
    "Published the page",
    "Forward the invoice",
    "Forwarded the files",
    "Reply to Anna",
    "Replied to the thread",
    "Book the flight",
    "Booked a table",
    "Withdraw the funds",
    "Withdrawn the offer",
    "Deletion of old backups",
    "Installation of the driver",
    "Update the payee",
    "Payer details changed",
    "Report bhejo",
    "Anna ko bhej do",
    "Aman ko paise do",
  ])("the wording %s is not retried blind", (text) => {
    expect(sideEffectRetry(text, false).retry).toBe(false);
  });

  it.each([
    "Read the note",
    "Read the report",
    "Check the weather",
    "List the open tabs",
    "Summarise the page",
    "Search the web for hotels",
    "write the notes",
    "Open the payload viewer",
    "Read the postcode list",
  ])("the plain wording %s is retried (no false stem)", (text) => {
    expect(sideEffectRetry(text, false).retry).toBe(true);
  });

  it("the new stems yield to a known read risk or a known outcome", () => {
    expect(sideEffectRetry("Purchase the licence", false, "read").retry).toBe(true);
    expect(sideEffectRetry("Reply to Anna", true).retry).toBe(true);
  });

  it("an inflected wording with a known outcome or read risk is retried", () => {
    expect(sideEffectRetry("Sending the report", true).retry).toBe(true);
    expect(sideEffectRetry("moved the folder", false, "read").retry).toBe(true);
    expect(sideEffectRetry("moved the folder", false, "write").retry).toBe(false);
    expect(sideEffectRetry("tidy", false, "exec").retry).toBe(false);
  });

  it("write and exec risk without a check is not retried, whatever the wording", () => {
    expect(sideEffectRetry("tidy the notes", false, "write").retry).toBe(false);
    expect(sideEffectRetry("tidy the notes", false, "exec").retry).toBe(false);
  });

  it("read risk is retried, even when the wording sounds risky", () => {
    expect(sideEffectRetry("tidy the notes", false, "read").retry).toBe(true);
    expect(sideEffectRetry("delete the note", false, "read").retry).toBe(true);
  });

  it("a checked step is retried at any risk", () => {
    expect(sideEffectRetry("tidy the notes", true, "write").retry).toBe(true);
    expect(sideEffectRetry("Send the quarterly mail", true, "exec").retry).toBe(true);
  });
});

describe("the keyword fallback tells a noun use from a verb", () => {
  it.each([
    "Check the order status",
    "Post-mortem notes",
    "Booking.com tab",
    "Search for a book on Python",
    "Install guide",
    "Check payment status",
    "Read the mail",
    "Check my email",
    "Who is the payer",
    "Summarise the sent folder",
    "Read the order",
    "paisa kitna hai",
    "ईमेल पढ़ो",
    "Check the run log",
    "Check the share price",
    "Check the upload speed",
    "Read the WhatsApp chat",
  ])("the noun use %s is retried", (text) => {
    expect(sideEffectRetry(text, false).retry, text).toBe(true);
  });

  it.each([
    "Run the cleanup script",
    "Upload the report",
    "Share the folder",
    "WhatsApp Ravi",
    "Rename the file",
    "Overwrite config",
    "Shut down the PC",
    "ईमेल भेजो",
  ])("the missed verb %s is not retried blind", (text) => {
    const verdict = sideEffectRetry(text, false);
    expect(verdict.retry, text).toBe(false);
    expect(verdict.reason).toBe("uncertain side effect needs reconciliation");
  });

  it("the verb position follows to, please, then and and", () => {
    for (const text of [
      "Please post the update",
      "Read the log and send it",
      "Check the page then publish it",
      "Remember to email Ravi",
      "Look at the notes and mail the invoice",
    ]) {
      expect(sideEffectRetry(text, false).retry, text).toBe(false);
    }
    for (const text of ["Read the post", "Look at the order", "Check the book list"]) {
      expect(sideEffectRetry(text, false).retry, text).toBe(true);
    }
  });

  it("write stays out of the stems", () => {
    expect(sideEffectRetry("write the notes", false).retry).toBe(true);
  });

  it("a stem is judged by Unicode-aware word edges, and a hyphen compound or a domain never matches", () => {
    expect(sideEffectRetry("Post-mortem of the outage", false).retry).toBe(true);
    expect(sideEffectRetry("Booking.com", false).retry).toBe(true);
    expect(sideEffectRetry("शिपमेंट भेजना है", false).retry).toBe(false);
    expect(sideEffectRetry("Installation of the driver", false).retry).toBe(false);
    expect(sideEffectRetry("Install manual", false).retry).toBe(true);
    expect(sideEffectRetry("Uninstall instructions", false).retry).toBe(true);
    expect(sideEffectRetry("Overwritten files list", false).retry).toBe(false);
    expect(sideEffectRetry("Shutdown the server", false).retry).toBe(false);
  });

  it("paise and paisa count only together with an action word", () => {
    expect(sideEffectRetry("paise kitne bache hain", false).retry).toBe(true);
    expect(sideEffectRetry("Ravi ko paise dena", false).retry).toBe(false);
    expect(sideEffectRetry("paise transfer karo", false).retry).toBe(false);
    expect(sideEffectRetry("paise nikalo", false).retry).toBe(false);
  });

  it("a known read risk still beats the new stems", () => {
    expect(sideEffectRetry("Upload the report", false, "read").retry).toBe(true);
    expect(sideEffectRetry("Check the report", false, "exec").retry).toBe(false);
  });
});

describe("a crashed step is not replayed when it may have a side effect", () => {
  const crashed = (title: string, toolRisk?: "read" | "write" | "exec"): TaskGraph[] => [
    {
      id: "graph-crash",
      request: title,
      priority: "owner",
      state: "running",
      createdAt: 1,
      updatedAt: 1,
      logs: [],
      runId: "graph-crash-run",
      nodes: [
        {
          id: "graph-crash-n1",
          title,
          instruction: title,
          kind: "goal",
          dependsOn: [],
          state: "running",
          attempts: 1,
          maxAttempts: 2,
          checkpoint: {
            at: 1,
            done: "",
            remaining: "",
            files: [],
            models: [],
            tools: [],
            result: "",
            nextAction: title,
            checked: false,
            ...(toolRisk ? { toolRisk } : {}),
          },
        },
      ],
    } as TaskGraph,
  ];

  it("settleCrashed does not replay a send-mail node, but replays a read step", async () => {
    const mail = new TaskGraphEngine();
    const ran: string[] = [];
    mail.registerRunner("goal", async ({ node }) => {
      ran.push(node.title);
      return { result: "ok", checked: true };
    });
    mail.hydrateFrom(crashed("Send the quarterly mail"), "full");
    await sleep(40);
    expect(ran).toEqual([]);
    expect(mail.get("graph-crash")!.nodes[0]!.state).toBe("interrupted");

    const read = new TaskGraphEngine();
    read.registerRunner("goal", async ({ node }) => {
      ran.push(node.title);
      return { result: "ok", checked: true };
    });
    read.hydrateFrom(crashed("Look at the notes", "read"), "full");
    await sleep(40);
    expect(ran).toEqual(["Look at the notes"]);
  });

  it("a crashed write-risk step is not replayed either, whatever its title says", async () => {
    const engine = new TaskGraphEngine();
    const ran: string[] = [];
    engine.registerRunner("goal", async ({ node }) => {
      ran.push(node.title);
      return { result: "ok", checked: true };
    });
    engine.hydrateFrom(crashed("Tidy the notes", "write"), "full");
    await sleep(40);
    expect(ran).toEqual([]);
    expect(engine.get("graph-crash")!.nodes[0]!.state).toBe("interrupted");
  });
});

describe("a clause break opens a verb position, a dot inside a name does not", () => {
  it("counts the word after a full stop, a comma or a new line", () => {
    expect(sideEffectRetry("Read the log, email Ravi", false).retry).toBe(false);
    expect(sideEffectRetry("Read the log. Post it", false).retry).toBe(false);
    expect(sideEffectRetry("Read the log\nUpload it", false).retry).toBe(false);
  });

  it("a stem glued to a file or a domain name is a noun", () => {
    expect(sideEffectRetry("Read config.run and settings.post", false).retry).toBe(true);
  });
});

describe("Hinglish verb-final, Devanagari and polite English side-effect wording", () => {
  it.each([
    "Ravi ko WhatsApp karo",
    "Ravi ko email karo",
    "Ravi ko mail kar do",
    "Ravi ko message kijiye",
    "Aman ko call karo",
    "Ravi ko payment karo",
    "file kar do",
    "ईमेल करो",
    "अमन को ईमेल करो",
    "भुगतान करो",
    "पेमेंट कर दो",
    "पैसे भेजो",
    "पैसे ट्रांसफर करो",
    "मैसेज भेजो",
    "व्हाट्सएप करो",
    "डिलीट करो",
    "पुरानी फाइल हटाओ",
    "purani file hatao",
    "Can you email Ravi",
    "Could you post it",
    "Would you mail the invoice",
    "Now post it",
    "Now email the team",
  ])("the wording %s is not retried blind", (text) => {
    const verdict = sideEffectRetry(text, false);
    expect(verdict.retry, text).toBe(false);
    expect(verdict.reason).toBe("uncertain side effect needs reconciliation");
  });

  it.each([
    "Ravi ka email padho",
    "email check karo",
    "mail dekho",
    "file padho",
    "call history dekho",
    "Read the mail",
    "Check my email",
    "Can you check my email",
    "Could you read the post",
    "Now check the order status",
    "Can you write the notes",
    "ईमेल पढ़ो",
    "ईमेल देखो",
    "भुगतान की स्थिति देखो",
    "पैसे कितने हैं",
    "मैसेज पढ़ो",
    "write the notes",
  ])("the read wording %s is retried", (text) => {
    expect(sideEffectRetry(text, false).retry, text).toBe(true);
  });

  it("a known read risk still beats the new wording", () => {
    expect(sideEffectRetry("Ravi ko email karo", false, "read").retry).toBe(true);
    expect(sideEffectRetry("Check the report", false, "write").retry).toBe(false);
  });

  it("a Devanagari nukta letter counts in either code point form", () => {
    expect(sideEffectRetry("\u095e\u093e\u0907\u0932 \u0915\u0930\u094b", false).retry).toBe(false);
    expect(sideEffectRetry("\u092b\u093c\u093e\u0907\u0932 \u0915\u0930\u094b", false).retry).toBe(
      false,
    );
  });
});

describe("the keyword fallback stays fast on hostile text", () => {
  const HOSTILE: Array<[string, string]> = [
    ["newlines only", "\n".repeat(50_000)],
    ["spaces only", " ".repeat(50_000)],
    ["newlines and spaces", "\n ".repeat(25_000)],
    ["repeated ko", "ko ".repeat(17_000)],
    ["repeated Devanagari marks", "क" + "ाे्".repeat(17_000)],
    ["a mail stem and spaces", "mail" + " ".repeat(50_000) + "x"],
    ["clause breaks", ". ".repeat(25_000)],
    ["repeated and", "and ".repeat(12_500)],
    ["repeated paise", "paise ".repeat(8_500)],
    ["repeated install", "install ".repeat(6_500)],
  ];

  it.each(HOSTILE)("%s finishes quickly", (_name, text) => {
    const started = performance.now();
    sideEffectRetry(text, false);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("the description is capped, so a long text is judged by its first 500 characters", () => {
    expect(sideEffectRetry(`${"read the note ".repeat(60)}delete it`, false).retry).toBe(true);
    expect(sideEffectRetry(`Delete it ${"read the note ".repeat(60)}`, false).retry).toBe(false);
  });
});
