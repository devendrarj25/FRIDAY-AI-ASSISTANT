/**
 * Ready-made automations. Each is one task of automations-plan.ts, so a press shows the same plan as a sentence and makes
 * nothing before the owner's yes. The workflows that ship with FRIDAY and carry a time or an event of their own are ready
 * too: they are listed from the workflow list itself, not repeated here.
 */
import type { AutomationTask } from "./automations-plan";
import type { WorkflowTrigger } from "./brain/workflow-model";
import { nextOccurrence, parseRecurrence } from "./speech-parse";

export type TemplateGroup = "day" | "money" | "pc" | "files" | "work" | "study";
export const TEMPLATE_GROUPS: readonly { key: TemplateGroup; label: string }[] = [
  { key: "day", label: "Day and health" },
  { key: "money", label: "Money and tax" },
  { key: "pc", label: "PC and internet" },
  { key: "files", label: "Files and downloads" },
  { key: "work", label: "Work" },
  { key: "study", label: "Study" },
];

export type AutomationTemplate = {
  key: string;
  group: TemplateGroup;
  title: string;
  about: string;
  /** Words the owner may say or search for it, Hinglish and Hindi too. */
  words: string;
  make: (now: number) => AutomationTask;
};

const reminder =
  (text: string, when: string): AutomationTemplate["make"] =>
  (now) => {
    const repeat = parseRecurrence(when)!;
    return { kind: "reminder", text, repeat, at: nextOccurrence(repeat, now)! };
  };
const notice =
  (text: string, trigger: WorkflowTrigger): AutomationTemplate["make"] =>
  () => ({ kind: "notice", text, trigger });
const look =
  (
    ref: string,
    action: string,
    name: string,
    does: string,
    when: string,
    args: Record<string, unknown> = {},
  ): AutomationTemplate["make"] =>
  () => ({
    kind: "tool",
    ref,
    action,
    name,
    does,
    risk: "safe",
    args,
    trigger: { kind: "schedule", when },
  });

export const AUTOMATION_TEMPLATES: readonly AutomationTemplate[] = [
  {
    key: "weather",
    group: "day",
    title: "Weather in the morning",
    about: "Every day at 07:00 the weather of your place.",
    words: "mausam subah मौसम",
    make: look(
      "tools/knowledge/weather",
      "forecast",
      "Weather",
      "The weather of the day",
      "daily 07:00",
    ),
  },
  {
    key: "headlines",
    group: "day",
    title: "Headlines at breakfast",
    about: "Every day at 08:30 the headlines of your news feeds.",
    words: "khabar samachar news समाचार खबर",
    make: look(
      "tools/knowledge/news-feeds",
      "headlines",
      "News Feeds",
      "The headlines",
      "daily 08:30",
    ),
  },
  {
    key: "medicine",
    group: "day",
    title: "Medicine at night",
    about: "Every day at 21:00. Change the words and the time after you made it.",
    words: "dawai दवाई",
    make: reminder("Take the medicine", "daily 21:00"),
  },
  {
    key: "stretch",
    group: "day",
    title: "Stand up and stretch",
    about: "On weekdays at 16:00.",
    words: "break aaram आराम",
    make: reminder("Stand up, stretch and rest your eyes for five minutes", "weekdays 16:00"),
  },
  {
    key: "sleep",
    group: "day",
    title: "Time to sleep",
    about: "Every day at 22:30.",
    words: "sona neend नींद",
    make: reminder("Close the day and go to sleep", "daily 22:30"),
  },
  {
    key: "gstr1",
    group: "money",
    title: "GSTR-1 of the month",
    about: "On the 9th, two days before the usual last date for monthly filers.",
    words: "gst return जीएसटी",
    make: reminder(
      "File GSTR-1 (last date for monthly filers is usually the 11th)",
      "monthly on the 9th 10:00",
    ),
  },
  {
    key: "gstr3b",
    group: "money",
    title: "GSTR-3B of the month",
    about: "On the 18th, two days before the usual last date for monthly filers.",
    words: "gst return जीएसटी",
    make: reminder(
      "File GSTR-3B and pay (last date for monthly filers is usually the 20th)",
      "monthly on the 18th 10:00",
    ),
  },
  {
    key: "tds",
    group: "money",
    title: "TDS payment",
    about: "On the 5th, two days before the usual last date.",
    words: "tax टीडीएस",
    make: reminder(
      "Pay the TDS of last month (usually by the 7th, for March by 30 April)",
      "monthly on the 5th 10:00",
    ),
  },
  {
    key: "electricity",
    group: "money",
    title: "Electricity bill",
    about: "On the 10th of every month.",
    words: "bijli bill बिजली",
    make: reminder("Look at the electricity bill and pay it", "monthly on the 10th 18:00"),
  },
  {
    key: "accounts",
    group: "money",
    title: "Accounts on Saturday",
    about: "Every Saturday at 18:00.",
    words: "hisab khata हिसाब",
    make: reminder("Write up the money that came and went this week", "every saturday 18:00"),
  },
  {
    key: "battery-low",
    group: "pc",
    title: "Battery is low",
    about: "Tells you at 20%, before the PC goes to sleep.",
    words: "charger बैटरी",
    make: notice("The battery is at {{trigger.level}}%. Plug in the charger.", {
      kind: "battery",
      below: 20,
    }),
  },
  {
    key: "internet-back",
    group: "pc",
    title: "Internet is back",
    about: "Tells you when the connection returns.",
    words: "net wifi इंटरनेट",
    make: notice("The internet is back.", { kind: "network", on: "online" }),
  },
  {
    key: "internet-gone",
    group: "pc",
    title: "Internet is gone",
    about: "Tells you after ten minutes without a connection.",
    words: "net wifi इंटरनेट",
    make: notice("No internet for ten minutes. Restart the router, or use the phone.", {
      kind: "network",
      on: "offline",
      minutes: 10,
    }),
  },
  {
    key: "backup",
    group: "pc",
    title: "Backup on Sunday",
    about: "Every Sunday at 11:00.",
    words: "copy drive बैकअप",
    make: reminder("Copy the important folders to the other drive", "every sunday 11:00"),
  },
  {
    key: "download-done",
    group: "files",
    title: "A download is finished",
    about: "Says the name of the file. Needs the Downloads watch.",
    words: "download डाउनलोड",
    make: notice("A download is finished: {{trigger.name}}", { kind: "download" }),
  },
  {
    key: "pdf-came",
    group: "files",
    title: "A PDF came in",
    about: "When a PDF lands in Downloads. Needs the Downloads watch.",
    words: "bill invoice पीडीएफ",
    make: notice("A PDF arrived: {{trigger.name}}", { kind: "download", pattern: "*.pdf" }),
  },
  {
    key: "tidy-downloads",
    group: "files",
    title: "Empty the Downloads folder",
    about: "On the last day of the month at 17:00.",
    words: "safai साफ",
    make: reminder(
      "Go through the Downloads folder and delete what is not needed",
      "last day of the month 17:00",
    ),
  },
  {
    key: "before-meeting",
    group: "work",
    title: "Ten minutes before a meeting",
    about: "For every event of the calendar you connected.",
    words: "calendar meeting मीटिंग",
    make: notice("{{trigger.title}} starts at {{trigger.time}}. Open your notes.", {
      kind: "calendar",
      minutesBefore: 10,
    }),
  },
  {
    key: "plan-day",
    group: "work",
    title: "Plan the day",
    about: "On weekdays at 09:30.",
    words: "kaam plan काम",
    make: reminder("Pick the three things that matter today", "weekdays 09:30"),
  },
  {
    key: "week-review",
    group: "work",
    title: "Look back on the week",
    about: "Every Friday at 17:30.",
    words: "hafta review हफ्ता",
    make: reminder("Write down what got done this week and what waits", "every friday 17:30"),
  },
  {
    key: "salary",
    group: "work",
    title: "Salary day",
    about: "On the last working day of the month at 11:00.",
    words: "payroll tankhwah वेतन",
    make: reminder("Prepare and send the salaries", "last working day of the month 11:00"),
  },
  {
    key: "study-hour",
    group: "study",
    title: "Study hour",
    about: "Every day at 19:00.",
    words: "padhai पढ़ाई",
    make: reminder("Study for one hour, phone away", "daily 19:00"),
  },
  {
    key: "revision",
    group: "study",
    title: "Sunday revision",
    about: "Every Sunday at 10:00.",
    words: "revision दोहराना",
    make: reminder("Go over what you learned this week", "every sunday 10:00"),
  },
];
