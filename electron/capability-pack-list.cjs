/**
 * FRIDAY · the packs that come with her: which skills, agents, plugins, tools, workflows and modules belong together for
 * one kind of day. Data only; electron/capability-packs.cjs switches them. `prompts` names categories of the prompt
 * library (tools/productivity/snippets/lib/prompt-list.cjs) that go with it.
 */
"use strict";

const pack = (slug, name, names, about, prompts, parts) => ({
  id: `friday/${slug}`,
  name,
  names,
  about,
  prompts,
  items: Object.entries(parts).flatMap(([place, list]) =>
    list.split(" ").map((slug_) => `${place}/${slug_}`),
  ),
});

const PACKS = [
  pack(
    "business",
    "Business and GST",
    ["Dhandha aur GST", "व्यापार और जीएसटी"],
    "Bills, GST dates, dues, books and papers of your own business.",
    ["business", "money"],
    {
      "plugins/installed": "business-desk bill-radar expense-catcher meeting-mate",
      "agents/system": "tax-clerk money-keeper document-maker paperwork-helper",
      "modules/automation": "invoice-gst-register hisab bills-and-renewals document-desk",
      "workflows/saved":
        "gst-return-calendar advance-tax-quarter invoice-to-register statement-import udhaar-follow-up follow-up-draft-queue month-end-hisab-close",
      "skills/core": "in-tax-invoice in-finance-calc in-id-check",
      "skills/custom": "business-papers freelancer-tax-gst contract-redflags negotiation-coach",
      "tools/productivity": "money-desk contacts",
      "tools/documents": "spreadsheets documents",
    },
  ),
  pack(
    "developer",
    "Developer",
    ["Developer ka kaam", "डेवलपर"],
    "Projects, reviews, checks before a commit, and safe dependencies.",
    ["developer"],
    {
      "plugins/installed": "commit-secret-guard project-resume",
      "agents/system": "software-engineer repo-watcher automation-builder",
      "agents/core": "project-checkup",
      "modules/developer": "project-doctor data-workbench",
      "workflows/saved":
        "project-morning pre-commit-check dependency-security developer-onboard-scan release-readiness-chain github-week-if-connected",
      "skills/core": "dev-json-tools dev-text-tools dev-project-checks ops-log-doctor",
      "skills/custom": "bug-hunter code-review code-change-kit repo-onboarding release-checklist",
      "tools/developer": "git-code github dev-env dev-runner package-lookup security-advisories",
      "tools/filesystem": "code-search",
    },
  ),
  pack(
    "study",
    "Study",
    ["Padhai", "पढ़ाई"],
    "Revision, notes, tests and a plan until the exam.",
    ["study"],
    {
      "plugins/installed": "study-companion focus-guard break-coach reading-queue",
      "agents/system": "study-coach researcher",
      "modules/automation": "study-room",
      "modules/communication": "reading-desk",
      "workflows/saved":
        "study-daily exam-countdown chapter-revision-kit form-photo-kit focus-block-start",
      "skills/core": "study-tools math-tools",
      "skills/custom":
        "exam-war-plan lesson-from-chapter doubt-solver-steps answer-writing-coach exam-form-photo-kit research-paper-reader",
      "tools/knowledge": "study-cards papers knowledge",
    },
  ),
  pack(
    "creator",
    "Creator",
    ["Creator ka kaam", "क्रिएटर"],
    "Videos, titles, captions and one text for many places.",
    ["creator"],
    {
      "plugins/installed": "creator-desk reading-queue",
      "agents/system": "creator-producer researcher",
      "modules/automation": "creator-studio",
      "workflows/saved": "video-publish-kit topic-watch recording-to-minutes",
      "skills/custom":
        "youtube-video-kit shorts-from-long hindi-hinglish-writer writing-coach presentation-builder",
      "tools/media": "creator-kit image-studio av-studio media-studio screen-recorder",
      "tools/documents": "slides-studio",
    },
  ),
  pack(
    "pc-care",
    "PC care",
    ["PC ki dekhbhaal", "पीसी की देखभाल"],
    "Health, backup, space and safety of this PC.",
    ["pc"],
    {
      "plugins/installed":
        "pc-health-guardian backup-watcher battery-heat-guard privacy-guard scam-shield network-watch download-sorter",
      "agents/system": "pc-mechanic security-guard file-librarian",
      "agents/core": "folder-report safety-checkup",
      "modules/system": "pc-health backup-centre folder-studio",
      "workflows/saved":
        "weekly-pc-health low-disk-rescue backup-on-drive backup-restore-test privacy-sweep internet-down-helper huge-file-census",
      "skills/core": "ops-log-doctor saf-link-check saf-password-check dev-command-help",
      "skills/custom": "digital-safety-check cyber-fraud-first-hour sec-backup-321",
      "tools/system": "system-monitor windows-repair file-safety event-logs",
      "tools/filesystem": "backup-sync disk-analyzer",
      "tools/network": "network-doctor",
    },
  ),
  pack(
    "daily",
    "Daily life",
    ["Roz ki zindagi", "रोज़ की ज़िंदगी"],
    "The day, bills, habits, meals and family papers.",
    ["daily", "messages"],
    {
      "plugins/installed":
        "day-brief bill-radar habit-coach break-coach light-night-shift screen-time-ledger",
      "agents/system": "everyday-helper chief-of-staff money-keeper",
      "modules/automation": "hisab bills-and-renewals",
      "modules/system": "personal-papers",
      "workflows/saved":
        "morning-briefing evening-wrapup sunday-planning-chain monthly-bills due-date-guard document-expiry meal-week-plan",
      "skills/core": "cal-planner life-calc health-calc",
      "skills/custom":
        "message-writer kitchen-helper family-budget-reset home-planner consumer-complaint govt-form-helper",
      "tools/productivity": "task-planner",
      "tools/time": "reminders timers holidays",
      "tools/knowledge": "weather news-feeds",
    },
  ),
  pack(
    "site-tender",
    "Site and tender",
    ["Site aur tender", "साइट और टेंडर"],
    "Daily reports, quantities, safety checks and tenders.",
    ["site", "business"],
    {
      "plugins/installed": "site-watch meeting-mate",
      "agents/system": "site-engineer document-maker data-analyst",
      "modules/automation": "site-register document-desk",
      "workflows/saved":
        "site-daily-report construction-weekly-pack safety-checklist-chain tender-check action-item-harvest",
      "skills/custom":
        "site-papers site-quantity-estimator tender.read contract-redflags risk-review spreadsheet-detective",
      "tools/documents": "spreadsheets pdf-studio documents",
      "tools/math": "math-units",
    },
  ),
  pack(
    "travel",
    "Travel",
    ["Safar", "सफ़र"],
    "The trip, its costs, papers and phrases.",
    ["daily"],
    {
      "plugins/installed": "price-release-watch expense-catcher",
      "agents/system": "travel-planner",
      "modules/system": "personal-papers",
      "workflows/saved": "trip-pack document-expiry",
      "skills/core": "life-calc cal-date-time",
      "skills/custom": "trip-planner-india trv-phrase-card",
      "tools/knowledge": "maps-routes weather india-codes alerts",
      "tools/math": "math-units",
      "tools/productivity": "language-studio",
    },
  ),
];

module.exports = { PACKS };
