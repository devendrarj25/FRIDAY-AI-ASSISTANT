/**
 * FRIDAY · the workflows of the marketplace
 *
 * Most are workflows that ship with FRIDAY: the entry names the one it is, nothing is written, and turning it on is a
 * switch on the Workflows page. The rest are real step lists over the shipped toolkits. A note is no step here.
 */
import type { MarketPack, MarketRisk } from "./marketplace";

type Entry = { slug: string; segment: string; name: string; description: string; tags: string[] };

const entry = (
  { slug, segment, name, description, tags }: Entry,
  over: Partial<MarketPack> & { risk?: MarketRisk },
): MarketPack => ({
  slug,
  tree: "workflows",
  segment,
  name,
  description,
  category: segment,
  version: "1.1.0",
  author: "FRIDAY Marketplace",
  permissions: [],
  risk: "safe",
  tags,
  ...over,
});

/** An entry that ships with FRIDAY already. */
const shipped = (
  slug: string,
  segment: string,
  name: string,
  description: string,
  id: string,
  tags: string[],
): MarketPack =>
  entry({ slug, segment, name, description, tags }, { builtin: `workflows/saved/${id}` });

const tool = (
  id: string,
  label: string,
  ref: string,
  action: string,
  args: Record<string, unknown> = {},
  over: Record<string, unknown> = {},
) => ({ id, label, kind: "tool", ref: `tools/${ref}`, action, args, risk: "safe", ...over });

export const MARKET_WORKFLOWS: MarketPack[] = [
  shipped(
    "morning-briefing",
    "templates",
    "Morning briefing",
    "The day in one look: calendar, tasks and what needs attention.",
    "morning-briefing",
    ["daily", "voice"],
  ),
  shipped(
    "workspace-cleanup",
    "templates",
    "Workspace cleanup",
    "Loose files, empty folders and duplicates in the FRIDAY folder.",
    "workspace-cleanup",
    ["cleanup"],
  ),
  shipped(
    "nightly-backup",
    "schedules",
    "Backup check",
    "Looks whether the last backup is there and can be read.",
    "backup-verify-chain",
    ["backup"],
  ),
  shipped(
    "repo-health",
    "templates",
    "Repository health",
    "What to look at in a project before the next commit.",
    "pre-commit-hygiene-chain",
    ["developer", "ci"],
  ),
  shipped(
    "release-notes",
    "templates",
    "Release notes",
    "Collects the changes of a project for a changelog entry.",
    "changelog-and-todo",
    ["release", "docs"],
  ),
  shipped(
    "inbox-triage",
    "templates",
    "Inbox triage",
    "Which mail needs you, when a mail service is connected.",
    "inbox-desk-triage",
    ["productivity"],
  ),
  shipped(
    "self-health",
    "schedules",
    "Self health check",
    "How this PC and FRIDAY are doing.",
    "self-health",
    ["self", "system"],
  ),
  shipped(
    "research-brief",
    "templates",
    "Research brief",
    "A short brief on a topic from what is found.",
    "research-brief-local",
    ["research"],
  ),
  shipped(
    "evening-wrapup",
    "schedules",
    "Evening wrap-up",
    "What was done today and what is open for tomorrow.",
    "evening-wrapup",
    ["daily", "self"],
  ),
  shipped(
    "meeting-notes",
    "templates",
    "Meeting action items",
    "The action items out of your notes.",
    "action-item-harvest",
    ["meetings", "productivity"],
  ),
  shipped(
    "document-intake",
    "templates",
    "Document intake",
    "Lists the documents of a folder for the knowledge base.",
    "knowledge-vault-index",
    ["knowledge", "rag"],
  ),
  shipped(
    "disk-guard",
    "schedules",
    "Disk guard",
    "Where the space went, before it runs out.",
    "disk-hotspot-chain",
    ["system", "maintenance"],
  ),
  shipped(
    "daily-desk",
    "schedules",
    "Daily desk summary",
    "The day's desk work in order.",
    "daily-desk-playbooks",
    ["productivity", "daily"],
  ),
  shipped(
    "weekly-books",
    "schedules",
    "Weekly books",
    "The week in your hisab.",
    "hisab-weekly-rollup",
    ["finance", "hisab"],
  ),
  shipped(
    "security-sweep",
    "schedules",
    "Security sweep",
    "Files in the FRIDAY folder whose names look like keys or passwords.",
    "secret-filename-hygiene",
    ["security"],
  ),
  shipped(
    "focus-block",
    "saved",
    "Focus block",
    "What to look at before an hour of quiet work.",
    "focus-block-start",
    ["productivity"],
  ),
  shipped(
    "build-and-verify",
    "templates",
    "Ready to release",
    "What a project still needs before a release.",
    "release-readiness-chain",
    ["build", "release"],
  ),
  entry(
    {
      slug: "site-watch",
      segment: "active",
      name: "Website watch",
      description:
        "Reads a page every hour and tells you when its text changed since the last look.",
      tags: ["monitor"],
    },
    {
      manifest: {
        schema: 2,
        schedule: "every 1 hours",
        inputs: [{ name: "page", label: "Address of the page", type: "text", required: true }],
        phrases: ["watch a page for changes", "website par nazar rakho"],
        steps: [
          tool("page", "Read the page", "browser/web", "extract_text", {
            url: "{{input.page}}",
            maxChars: 20000,
          }),
          {
            id: "changed",
            label: "Is it different from the last look?",
            kind: "branch",
            if: {
              all: [
                { value: "{{last.page}}", op: "not-empty" },
                { value: "{{steps.page}}", op: "not-equals", than: "{{last.page}}" },
              ],
            },
            then: [
              {
                id: "what",
                label: "Say what is new",
                kind: "brain",
                prompt: "Two versions of one page. Say in at most three lines what is new.",
                data: { before: "{{last.page}}", now: "{{steps.page}}" },
              },
              {
                id: "tell",
                label: "Tell me",
                kind: "notify",
                title: "{{input.page}} changed",
                text: "{{steps.what.text}}",
              },
            ],
            else: [
              {
                id: "same",
                label: "Nothing new",
                kind: "stop",
                message: "No change.",
                silent: true,
              },
            ],
          },
        ],
      },
    },
  ),
  entry(
    {
      slug: "model-warmup",
      segment: "schedules",
      name: "Model warm-up",
      description:
        "Loads the model on this PC before the working day, so the first answer comes fast.",
      tags: ["models"],
    },
    {
      manifest: {
        schema: 2,
        schedule: "weekdays 9am",
        steps: [
          {
            id: "hello",
            label: "Wake the local model",
            kind: "brain",
            prompt: "Answer with the one word: ready",
            private: true,
          },
          { id: "end", label: "Done", kind: "stop", message: "The model is loaded.", silent: true },
        ],
      },
    },
  ),
  entry(
    {
      slug: "memory-maintenance",
      segment: "schedules",
      name: "Memory review",
      description:
        "Once a week: what FRIDAY learned lately, so you can correct it. The tidy-up itself runs every night on its own.",
      tags: ["memory", "self"],
    },
    {
      manifest: {
        schema: 2,
        schedule: "every sunday 11am",
        steps: [
          tool("recent", "What she learned lately", "productivity/notes-memory", "recent", {
            limit: 30,
          }),
          {
            id: "look",
            label: "Look for repeats and contradictions",
            kind: "brain",
            prompt:
              "These are memories FRIDAY kept. Name the ones that repeat or contradict each other, at most five lines. Say so if there are none.",
            data: "{{steps.recent}}",
            private: true,
          },
          {
            id: "tell",
            label: "Tell me",
            kind: "notify",
            title: "Memory review",
            text: "{{steps.look.text}}",
          },
        ],
      },
    },
  ),
  entry(
    {
      slug: "learning-loop",
      segment: "schedules",
      name: "What went wrong lately",
      description: "Twice a day: the errors of this PC and the one worth fixing first.",
      tags: ["self", "learning"],
    },
    {
      manifest: {
        schema: 2,
        schedule: "every 12h",
        notify: "problems",
        steps: [
          tool("errors", "Recent errors", "system/event-logs", "recent_errors", {
            hours: 12,
            limit: 20,
          }),
          tool(
            "cause",
            "Look for a known cause",
            "system/windows-repair",
            "diagnose",
            {},
            {
              onError: "continue",
            },
          ),
          {
            id: "first",
            label: "Which one first",
            kind: "brain",
            prompt: "Say in at most three lines which problem is worth fixing first and why.",
            data: { errors: "{{steps.errors}}", causes: "{{steps.cause}}" },
          },
          {
            id: "tell",
            label: "Tell me",
            kind: "notify",
            title: "Worth fixing first",
            text: "{{steps.first.text}}",
          },
        ],
      },
    },
  ),
  entry(
    {
      slug: "data-refresh",
      segment: "templates",
      name: "Data refresh",
      description: "Fetches a CSV every night and says how one column stands against yesterday.",
      tags: ["data", "schedule"],
    },
    {
      risk: "write",
      manifest: {
        schema: 2,
        schedule: "daily 02:00",
        inputs: [
          { name: "source", label: "Address of the CSV", type: "text", required: true },
          { name: "column", label: "Column to watch", type: "text", required: true },
        ],
        steps: [
          tool(
            "get",
            "Fetch the file",
            "browser/web",
            "download",
            { url: "{{input.source}}", name: "data-refresh.csv" },
            { risk: "write" },
          ),
          tool("stats", "Read the column", "documents/spreadsheets", "stats", {
            path: "{{steps.get.path || steps.get.file}}",
            column: "{{input.column}}",
          }),
          {
            id: "say",
            label: "Compare with the last time",
            kind: "brain",
            prompt:
              "Compare the two in at most three lines. Say so if there is nothing to compare with yet.",
            data: { now: "{{steps.stats}}", before: "{{last.stats}}" },
          },
          {
            id: "tell",
            label: "Tell me",
            kind: "notify",
            title: "Data refresh",
            text: "{{steps.say.text}}",
          },
        ],
      },
    },
  ),
];
