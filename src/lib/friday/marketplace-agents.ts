/**
 * FRIDAY · what the agents of the marketplace work with
 *
 * Each one has a goal, a short method and an allow-list of toolkit actions that ship with FRIDAY, so an agent that is
 * installed can do its work at once. A fixed plan stands where the work is always the same; everywhere else the words of
 * the request (and a model, when there is one) choose from the list. What changes something waits for the owner's yes.
 */
import type { AgentEval, AgentPlanStep } from "./agent-runtime";

export type AgentWork = {
  goal: string;
  instructions: string;
  tools: string[];
  /** Skills that every FRIDAY has. */
  skills?: string[];
  plan?: (Pick<AgentPlanStep, "id" | "use"> & Partial<AgentPlanStep>)[];
  phrases: string[];
  evals?: AgentEval[];
};

const WEB = [
  "tools/browser/web#search",
  "tools/browser/web#extract_text",
  "tools/browser/web#research",
];
const PAGES = ["tools/browser/web#extract_text", "tools/browser/web#extract_links"];
const SITE = [
  "tools/network/network-doctor#http_head",
  "tools/network/network-doctor#tls",
  "tools/network/network-doctor#dns",
];
const SHEETS = [
  "tools/documents/spreadsheets#sheets",
  "tools/documents/spreadsheets#read",
  "tools/documents/spreadsheets#stats",
  "tools/documents/spreadsheets#filter",
  "tools/documents/spreadsheets#pivot",
];
const READ_DOC = ["tools/documents/documents#extract", "tools/documents/pdf-studio#page_text"];
const REPO = [
  "tools/developer/git-code#status",
  "tools/developer/git-code#diff",
  "tools/developer/git-code#project_summary",
  "tools/filesystem/code-search#grep",
  "tools/filesystem/code-search#todo_scan",
];
const LEAKS = [
  "tools/developer/security-advisories#scan_lockfile",
  "tools/developer/security-advisories#package_vulns",
  "tools/developer/security-advisories#cve",
];
const OWN_TARGET =
  "Work only on a site, a PC or a project the owner names as his own. Look, never attack.";

export const AGENT_WORK: Record<string, AgentWork> = {
  "research-agent": {
    goal: "Answer a question from several web sources and name each source",
    instructions:
      "Search first, then open the two or three pages that answer the question. Prefer the original source over a report about it. Say what the sources agree on, where they differ, and give each source with its link.",
    tools: WEB,
    skills: ["web.search", "web.read"],
    phrases: [
      "research {topic} and give me the sources",
      "{topic} pe research karo",
      "{topic} पर रिसर्च करो",
    ],
  },
  "coder-agent": {
    goal: "Change code in a project in small, checked steps",
    instructions:
      "Read the files that matter before you change anything. Make the smallest change that does what was asked, then run the project's own check or tests.",
    tools: [
      ...REPO,
      "tools/filesystem/files#read",
      "tools/filesystem/files#write",
      "tools/filesystem/code-search#symbols",
      "tools/developer/dev-runner#run_tests",
      "tools/developer/dev-runner#typecheck",
    ],
    phrases: ["change the code so that {goal}", "code me {goal} badal do", "कोड में {goal} बदलो"],
  },
  "reviewer-agent": {
    goal: "Read a change before it is applied and name what is wrong with it",
    instructions:
      "Read the difference. Look for faults, lost data, missing checks and secrets in the text. Name the file and the line for each finding, the serious ones first. If nothing is wrong, say so.",
    tools: REPO,
    plan: [
      { id: "state", use: "tools/developer/git-code#status", title: "What changed" },
      {
        id: "diff",
        use: "tools/developer/git-code#diff",
        title: "Read the change",
        args: { statOnly: false },
      },
      {
        id: "todo",
        use: "tools/filesystem/code-search#todo_scan",
        title: "Open TODOs",
        optional: true,
      },
    ],
    phrases: ["review my changes", "mere changes review karo", "मेरे बदलाव देखो"],
  },
  "test-agent": {
    goal: "Run a project's tests and say which failure matters",
    instructions:
      "See which scripts the project has, run its tests, and group the failures by their cause. Name the first real fault, not every line that follows from it.",
    tools: [
      "tools/developer/dev-runner#npm_scripts",
      "tools/developer/dev-runner#run_tests",
      "tools/developer/dev-runner#lint",
      "tools/developer/dev-runner#typecheck",
      ...REPO,
    ],
    phrases: [
      "run the tests and tell me what broke",
      "tests chalao aur batao kya toota",
      "टेस्ट चलाओ",
    ],
  },
  "ops-agent": {
    goal: "Say how this PC is doing and what needs care",
    instructions:
      "Read the state of the PC. Report only what is unusual, the most serious thing first.",
    tools: [
      "tools/system/system-monitor#overview",
      "tools/filesystem/disk-analyzer#drives",
      "tools/system/task-manager#top",
      "tools/system/event-logs#recent_errors",
      "tools/system/windows-repair#pending_reboot",
    ],
    plan: [
      { id: "pc", use: "tools/system/system-monitor#overview", title: "The PC" },
      {
        id: "disk",
        use: "tools/filesystem/disk-analyzer#drives",
        title: "Free space",
        optional: true,
      },
      {
        id: "top",
        use: "tools/system/task-manager#top",
        title: "Busiest programs",
        args: { by: "cpu", limit: 8 },
        optional: true,
      },
      {
        id: "errors",
        use: "tools/system/event-logs#recent_errors",
        title: "Errors of the last day",
        args: { hours: 24, limit: 20 },
        optional: true,
      },
      {
        id: "reboot",
        use: "tools/system/windows-repair#pending_reboot",
        title: "Restart needed",
        optional: true,
      },
    ],
    phrases: [
      "check the health of my pc",
      "mera pc theek chal raha hai kya",
      "मेरा पीसी कैसा चल रहा है",
    ],
    evals: [
      {
        name: "one part missing does not lose the rest",
        prompt: "check my pc",
        answers: {
          "tools/system/system-monitor#overview": { value: { text: "CPU 12%, memory 61%" } },
          "tools/filesystem/disk-analyzer#drives": { value: { text: "C: 40 GB free of 476 GB" } },
          "tools/system/task-manager#top": { ok: false, error: "Only on Windows" },
          "tools/system/event-logs#recent_errors": { ok: false, error: "Only on Windows" },
          "tools/system/windows-repair#pending_reboot": { ok: false, error: "Only on Windows" },
        },
        expect: {
          status: "done",
          uses: ["tools/filesystem/disk-analyzer#drives"],
          never: [],
          says: ["memory 61%", "40 GB free"],
        },
      },
    ],
  },
  "security-agent": {
    goal: "Find known holes in a project's packages and secrets in its files",
    instructions: `${OWN_TARGET} Check the lock file against the known advisories, then search the text for keys and passwords. Never write a found secret into the report: name its file and line.`,
    tools: [
      ...LEAKS,
      "tools/filesystem/code-search#grep",
      "tools/system/file-safety#protection_status",
    ],
    phrases: [
      "check this project for security holes",
      "is project me security problem dekho",
      "इस प्रोजेक्ट की सुरक्षा जांचो",
    ],
  },
  "data-agent": {
    goal: "Answer a question from a table and show the numbers behind it",
    instructions:
      "See which sheets and columns there are, then use the smallest step that answers the question. Say how many rows were read and which were left out.",
    tools: [...SHEETS, "tools/data/data-toolkit#sqlite_query", "tools/data/charts#chart_from_csv"],
    phrases: [
      "analyse this excel file {path}",
      "{path} ka data dekh kar batao",
      "इस एक्सेल का डेटा समझाओ",
    ],
  },
  "writer-agent": {
    goal: "Turn notes or a file into a finished text",
    instructions:
      "Keep the facts of the source and add none. Write short sentences. Offer the finished text before anything is saved.",
    tools: [
      ...READ_DOC,
      "tools/productivity/language-studio#rewrite",
      "tools/productivity/language-studio#proofread",
      "tools/productivity/language-studio#letter",
      "tools/developer/git-code#changelog_draft",
      "tools/filesystem/files#write",
    ],
    phrases: [
      "write a document from these notes",
      "in notes se document likho",
      "इन नोट्स से लेख लिखो",
    ],
  },
  "planner-agent": {
    goal: "Turn a goal into steps that can be ticked off, next to what is already planned",
    instructions:
      "Break the goal into steps that each have a clear end. Look at the open tasks first, so nothing is planned twice.",
    tools: [
      "tools/productivity/task-planner#break_down",
      "tools/productivity/task-planner#list_tasks",
      "tools/productivity/task-planner#plan_day",
      "tools/productivity/task-planner#add_task",
    ],
    plan: [
      {
        id: "open",
        use: "tools/productivity/task-planner#list_tasks",
        title: "Open tasks",
        args: { filter: "open", limit: 20 },
        optional: true,
      },
      {
        id: "steps",
        use: "tools/productivity/task-planner#break_down",
        title: "The steps",
        args: { goal: "{{prompt}}" },
      },
    ],
    phrases: ["break {goal} into steps", "{goal} ka plan banao", "{goal} की योजना बनाओ"],
  },
  "inbox-agent": {
    goal: "Show only what needs a decision today",
    instructions: "Put what is overdue first, then today. Leave out what needs nothing.",
    tools: [
      "tools/productivity/task-planner#list_tasks",
      "tools/time/reminders#due",
      "tools/productivity/notes-memory#recent",
    ],
    plan: [
      {
        id: "late",
        use: "tools/productivity/task-planner#list_tasks",
        title: "Overdue",
        args: { filter: "overdue" },
      },
      {
        id: "today",
        use: "tools/productivity/task-planner#list_tasks",
        title: "Today",
        args: { filter: "today" },
      },
      { id: "due", use: "tools/time/reminders#due", title: "Reminders", optional: true },
    ],
    phrases: ["what needs my decision today", "aaj mujhe kya dekhna hai", "आज मुझे क्या देखना है"],
  },
  "monitor-agent": {
    goal: "Say what is new in the feeds and on the pages the owner follows",
    instructions: "Read what is new since the last run. Say it in one line each, with the link.",
    tools: [
      "tools/knowledge/news-feeds#read",
      "tools/knowledge/news-feeds#search_feeds",
      ...PAGES,
      ...SITE,
    ],
    phrases: ["what is new in my feeds", "mere feeds me naya kya hai", "मेरे फ़ीड में नया क्या है"],
  },
  "desktop-agent": {
    goal: "Arrange windows and start programs as asked",
    instructions: "See which windows are open first. Close nothing that was not named.",
    tools: [
      "tools/applications/window-layout#windows",
      "tools/applications/window-layout#snap",
      "tools/applications/window-layout#restore",
      "tools/applications/work-setups#list_setups",
      "tools/applications/work-setups#preview",
      "tools/applications/work-setups#launch_setup",
      "tools/filesystem/files#organize",
    ],
    phrases: ["arrange my windows", "windows ko side by side lagao", "विंडो को साथ में लगाओ"],
  },
  "finance-agent": {
    goal: "Show where the money went this month and what is over budget",
    instructions:
      "Use the owner's own books. Give totals per group and name the largest entries. Give no advice on investments.",
    tools: [
      "tools/productivity/money-desk#summary",
      "tools/productivity/money-desk#search_entries",
      "tools/productivity/money-desk#budget_status",
      "tools/productivity/money-desk#udhaar_balance",
      ...SHEETS,
    ],
    plan: [
      {
        id: "month",
        use: "tools/productivity/money-desk#summary",
        title: "This month",
        args: { period: "month" },
      },
      {
        id: "budget",
        use: "tools/productivity/money-desk#budget_status",
        title: "Budgets",
        optional: true,
      },
    ],
    phrases: [
      "summarise my spending this month",
      "is mahine ka kharcha batao",
      "इस महीने का खर्च बताओ",
    ],
  },
  "learning-agent": {
    goal: "Say what FRIDAY has kept and what she could do better",
    instructions:
      "Look at what is remembered and what is installed. Name at most three concrete improvements.",
    tools: [
      "tools/productivity/notes-memory#status",
      "tools/productivity/notes-memory#recent",
      "tools/system/system-monitor#friday_inventory",
    ],
    plan: [
      { id: "memory", use: "tools/productivity/notes-memory#status", title: "Memory" },
      {
        id: "recent",
        use: "tools/productivity/notes-memory#recent",
        title: "Kept lately",
        args: { limit: 10 },
      },
    ],
    phrases: ["what have you learned lately", "tumne kya naya seekha", "तुमने क्या नया सीखा"],
  },
  "market-data-agent": {
    goal: "Give the latest prices of what the owner follows",
    instructions:
      "Give each price with its time and source. Read only: no order, no login, no advice.",
    tools: [
      "tools/data/crypto-prices#price",
      "tools/data/mutual-funds#search",
      "tools/data/mutual-funds#nav",
      "tools/math/math-units#rates",
      "tools/browser/web#search",
    ],
    phrases: ["latest nav of {fund}", "{coin} ka bhav kya hai", "{fund} का भाव बताओ"],
  },
  "technical-analysis-agent": {
    goal: "Work out trend and spread from a price series",
    instructions:
      "Use only the numbers that were read. Name the period. Say what the figures are, not what to buy.",
    tools: [
      "tools/data/crypto-prices#history",
      "tools/data/mutual-funds#returns",
      "tools/data/mutual-funds#history",
      "tools/math/math-units#stats",
      "tools/math/math-units#regression",
      ...SHEETS,
    ],
    phrases: ["trend of {fund} over a year", "{coin} ka trend batao", "{fund} का रुझान बताओ"],
  },
  "portfolio-risk-agent": {
    goal: "Show what the holdings are worth and where too much sits in one place",
    instructions:
      "Value the holdings, give the share of each, and mark what is above a third of the whole. Place no order.",
    tools: [
      "tools/data/mutual-funds#holdings_list",
      "tools/data/mutual-funds#holdings_value",
      "tools/math/math-units#stats",
      ...SHEETS,
    ],
    plan: [
      { id: "list", use: "tools/data/mutual-funds#holdings_list", title: "Holdings" },
      {
        id: "value",
        use: "tools/data/mutual-funds#holdings_value",
        title: "Worth now",
        after: ["list"],
      },
    ],
    phrases: [
      "how risky is my portfolio",
      "mera portfolio kitna risky hai",
      "मेरे निवेश में जोखिम कितना है",
    ],
  },
  "trade-signal-agent": {
    goal: "Put prices and trend into one plain statement with its reasons",
    instructions:
      "Say what the figures show, how sure that is, and what speaks against it. It is a reading, not advice.",
    tools: [
      "tools/data/crypto-prices#price",
      "tools/data/crypto-prices#history",
      "tools/data/mutual-funds#returns",
      "tools/data/mutual-funds#compare",
      "tools/math/math-units#stats",
    ],
    phrases: [
      "what do the numbers say about {coin}",
      "{coin} ka signal batao",
      "{coin} के आंकड़े क्या कहते हैं",
    ],
  },
  "tender-discovery-agent": {
    goal: "Find open tenders for a trade and a place",
    instructions:
      "Search with the trade, the place and the word tender. Open the portal's own page before you name a tender. Give number, buyer, last date and link; say when a date could not be read.",
    tools: WEB,
    phrases: [
      "find tenders for {trade} in {place}",
      "{place} me {trade} ke tender dhundo",
      "{place} में {trade} के टेंडर ढूंढो",
    ],
  },
  "tender-analysis-agent": {
    goal: "Read a tender document into scope, eligibility, quantities, dates and money",
    instructions:
      "Take every fact from the document and name the page or clause. What the document does not say is written as not stated.",
    tools: [...READ_DOC, ...SHEETS],
    skills: ["tender.read", "docs.extract"],
    phrases: [
      "read this tender {path}",
      "ye tender padh kar batao {path}",
      "यह टेंडर पढ़कर बताओ {path}",
    ],
  },
  "bid-planning-agent": {
    goal: "Turn a tender into dated work up to the last day",
    instructions:
      "Work back from the last date and keep two working days free. Offer the tasks before they are added.",
    tools: [
      ...READ_DOC,
      "tools/productivity/task-planner#break_down",
      "tools/productivity/task-planner#add_task",
      "tools/time/holidays#workdays_between",
    ],
    phrases: [
      "plan the bid for {tender}",
      "{tender} ki bid ka plan banao",
      "{tender} की बोली की योजना बनाओ",
    ],
  },
  "go-no-go-agent": {
    goal: "Say whether a tender is worth a bid, with the reasons",
    instructions:
      "Compare what the tender asks with what the owner said about his firm. List what is met, what is not met and what is unknown. Recommend only when nothing essential is unknown.",
    tools: [
      ...READ_DOC,
      "tools/productivity/notes-memory#recall",
      "tools/math/math-units#evaluate",
    ],
    skills: ["tender.read"],
    phrases: [
      "should we bid for {tender}",
      "{tender} me bid karein ya nahi",
      "{tender} में बोली लगाएं या नहीं",
    ],
  },
  "compliance-checklist-agent": {
    goal: "Make the list of papers a tender wants and mark which are there",
    instructions:
      "Take each demand from the document with its clause. Look for the paper in the folder by name. Offer the list before it is saved.",
    tools: [
      ...READ_DOC,
      "tools/filesystem/files#list",
      "tools/filesystem/pc-search#find",
      "tools/filesystem/files#write",
    ],
    skills: ["tender.read"],
    phrases: [
      "checklist for this tender {path}",
      "is tender ki checklist banao {path}",
      "इस टेंडर की चेकलिस्ट बनाओ",
    ],
  },
  "recon-agent": {
    goal: "Show what one of the owner's own sites tells the outside",
    instructions: OWN_TARGET,
    tools: [...SITE, "tools/network/network-doctor#tcp_check"],
    phrases: [
      "what does my site {host} show outside",
      "meri site {host} bahar kya dikhati hai",
      "मेरी साइट {host} बाहर क्या दिखाती है",
    ],
  },
  "vulnerability-scan-agent": {
    goal: "List the known holes in a project or a package, the exploited ones first",
    instructions: `${OWN_TARGET} Give for each hole its number, its weight and the version that closes it.`,
    tools: [
      ...LEAKS,
      "tools/developer/security-advisories#exploited_list",
      "tools/developer/security-advisories#exploit_likelihood",
      "tools/developer/security-advisories#end_of_life",
    ],
    phrases: [
      "known vulnerabilities in {package}",
      "{package} me koi security hole hai kya",
      "{package} में कोई कमी है क्या",
    ],
  },
  "pentest-report-agent": {
    goal: "Turn findings into a report that says what to fix first",
    instructions: `${OWN_TARGET} Order the findings by what they could cost. For each: what, where, proof, the repair.`,
    tools: [...READ_DOC, ...LEAKS, "tools/filesystem/files#write"],
    phrases: [
      "make a report from these findings",
      "in findings ki report banao",
      "इन नतीजों की रिपोर्ट बनाओ",
    ],
  },
  "site-uptime-agent": {
    goal: "Say whether a site answers and how long its certificate lasts",
    instructions:
      "Give the answer, the time it took and the last day of the certificate. Under 21 days is a warning.",
    tools: SITE,
    phrases: ["is {host} up", "{host} chal rahi hai kya", "{host} चल रही है क्या"],
  },
  "website-watch-agent": {
    goal: "Say what changed on a page since the last look",
    instructions:
      "Read the page, compare it with what the last run kept, and say what is new or gone. The first run only keeps it.",
    tools: [...PAGES, ...SITE, "tools/text/text-toolkit#diff"],
    phrases: ["watch {url} for changes", "{url} me kya badla", "{url} में क्या बदला"],
  },
  "osint-agent": {
    goal: "Gather what is public about a topic or a firm",
    instructions:
      "Public pages only, each with its link. Nothing private about a person: no address, no family, no account.",
    tools: [...WEB, "tools/knowledge/knowledge#summary"],
    skills: ["web.search", "web.read"],
    phrases: [
      "what is publicly known about {firm}",
      "{firm} ke bare me public jankari",
      "{firm} के बारे में सार्वजनिक जानकारी",
    ],
  },
  "fact-check-agent": {
    goal: "Say whether a claim holds, with the sources for and against",
    instructions:
      "Look for the original source of the claim, then for one that says otherwise. Answer holds, does not hold or cannot be said, and give both sides with links.",
    tools: [...WEB, "tools/knowledge/knowledge#fact"],
    phrases: ["is it true that {claim}", "kya ye sach hai ki {claim}", "क्या यह सच है कि {claim}"],
  },
  "competitor-watch-agent": {
    goal: "Say what another firm changed on its public pages",
    instructions:
      "Read the page, compare it with what the last run kept, and name new offers and prices with their link.",
    tools: [...PAGES, "tools/browser/web#search", "tools/text/text-toolkit#diff"],
    phrases: [
      "what did {firm} change on its site",
      "{firm} ne site pe kya badla",
      "{firm} ने साइट पर क्या बदला",
    ],
  },
  "memory-curator": {
    goal: "Show what is remembered about a topic and what could go",
    instructions:
      "Read before you change. Offer each note to forget by its words; forget nothing that was not named.",
    tools: [
      "tools/productivity/notes-memory#status",
      "tools/productivity/notes-memory#recent",
      "tools/productivity/notes-memory#recall",
      "tools/productivity/notes-memory#note_list",
      "tools/productivity/notes-memory#forget",
    ],
    phrases: [
      "clean up your memory about {topic}",
      "{topic} ke bare me kya yaad hai",
      "{topic} के बारे में क्या याद है",
    ],
  },
  "scheduler-agent": {
    goal: "Lay out a day so that everything has its time",
    instructions:
      "Start from the open tasks and the working hours. Leave breaks. Say what does not fit instead of squeezing it in.",
    tools: [
      "tools/productivity/task-planner#plan_day",
      "tools/productivity/task-planner#list_tasks",
      "tools/time/reminders#due",
      "tools/time/reminders#add",
      "tools/time/holidays#is_holiday",
    ],
    plan: [
      { id: "day", use: "tools/productivity/task-planner#plan_day", title: "The day" },
      { id: "due", use: "tools/time/reminders#due", title: "Reminders", optional: true },
    ],
    phrases: ["plan my day", "mera din plan karo", "मेरा दिन प्लान करो"],
  },
  "translator-agent": {
    goal: "Translate a text and keep its meaning, names and numbers",
    instructions: "Keep names, numbers and code as they are. Say when a word has no clear match.",
    tools: [
      "tools/productivity/language-studio#translate",
      "tools/productivity/language-studio#detect_language",
      ...READ_DOC,
    ],
    phrases: [
      "translate this to {language}",
      "ise {language} me translate karo",
      "इसका {language} में अनुवाद करो",
    ],
  },
  "support-agent": {
    goal: "Answer a question from the owner's own documents and name the file and the page",
    instructions:
      "Find the files that speak of the question, read them, and quote the place. If no file says it, answer that the documents do not say it.",
    tools: [
      ...READ_DOC,
      "tools/filesystem/pc-search#find_content",
      "tools/filesystem/pc-search#find",
      "tools/filesystem/files#read",
    ],
    phrases: [
      "what do my documents say about {topic}",
      "mere documents me {topic} ke bare me kya hai",
      "मेरे दस्तावेज़ों में {topic} के बारे में क्या है",
    ],
  },
  "cleanup-agent": {
    goal: "Find what fills the disk and offer what can go to the Recycle Bin",
    instructions:
      "Measure first. Offer only temporary files and what is plainly old and large; name each file. Nothing goes without a yes.",
    tools: [
      "tools/filesystem/disk-analyzer#drives",
      "tools/filesystem/disk-analyzer#largest_files",
      "tools/filesystem/disk-analyzer#old_files",
      "tools/filesystem/disk-analyzer#temp_report",
      "tools/filesystem/disk-analyzer#clean_temp",
      "tools/filesystem/files#find_duplicates",
    ],
    plan: [
      { id: "space", use: "tools/filesystem/disk-analyzer#drives", title: "Free space" },
      {
        id: "temp",
        use: "tools/filesystem/disk-analyzer#temp_report",
        title: "Temporary files",
        optional: true,
      },
    ],
    phrases: [
      "what can I clean up on my disk",
      "disk me kya saaf kar sakte hain",
      "डिस्क में क्या साफ कर सकते हैं",
    ],
  },
  "desk-agent": {
    goal: "Show the state of the desk: open tasks, reminders and the last notes",
    instructions: "What is late comes first. One line each.",
    tools: [
      "tools/productivity/task-planner#list_tasks",
      "tools/productivity/task-planner#week_review",
      "tools/time/reminders#due",
      "tools/productivity/notes-memory#note_list",
    ],
    plan: [
      {
        id: "tasks",
        use: "tools/productivity/task-planner#list_tasks",
        title: "Open tasks",
        args: { filter: "open", limit: 20 },
      },
      { id: "due", use: "tools/time/reminders#due", title: "Reminders", optional: true },
      {
        id: "notes",
        use: "tools/productivity/notes-memory#note_list",
        title: "Notes",
        optional: true,
      },
    ],
    phrases: ["how does my desk look", "mere desk pe kya pending hai", "मेरे डेस्क पर क्या बाकी है"],
  },
  "hisab-agent": {
    goal: "Bring a bank statement into the books and show what came in and went out",
    instructions:
      "Show the entries that were read before they are saved. An entry that cannot be sorted is named, not guessed.",
    tools: [
      "tools/productivity/money-desk#import_preview",
      "tools/productivity/money-desk#import_statement",
      "tools/productivity/money-desk#summary",
      "tools/productivity/money-desk#search_entries",
      "tools/productivity/money-desk#udhaar_balance",
    ],
    skills: ["docs.extract"],
    phrases: [
      "import this statement {path}",
      "is statement ka hisab karo {path}",
      "इस स्टेटमेंट का हिसाब करो",
    ],
  },
  "tender-agent": {
    goal: "Quote what a tender says about a question, or say that it does not",
    instructions:
      "Quote the clause word for word with its number or page. If the document does not say it, answer: not stated.",
    tools: READ_DOC,
    skills: ["tender.read", "docs.extract"],
    phrases: [
      "what does the tender say about {topic}",
      "tender me {topic} ke bare me kya likha hai",
      "टेंडर में {topic} के बारे में क्या लिखा है",
    ],
  },
};

/**
 * The entries whose work an agent that ships with FRIDAY does already, with more tools and its own checks. Such an entry
 * opens that agent instead of installing a second, smaller one.
 */
export const AGENT_BUILTIN: Readonly<Record<string, string>> = {
  "research-agent": "agents/system/researcher",
  "coder-agent": "agents/system/software-engineer",
  "ops-agent": "agents/system/pc-mechanic",
  "data-agent": "agents/system/data-analyst",
  "writer-agent": "agents/system/document-maker",
  "planner-agent": "agents/system/chief-of-staff",
  "scheduler-agent": "agents/system/chief-of-staff",
  "desk-agent": "agents/system/chief-of-staff",
  "finance-agent": "agents/system/money-keeper",
};

/** The manifest of a marketplace agent: its role, and what it works with. */
export function agentManifest(
  slug: string,
  manifest: Record<string, unknown>,
): Record<string, unknown> {
  const work = AGENT_WORK[slug];
  if (!work) return manifest;
  return { ...manifest, skills: [], ...work, schema: 2 };
}
