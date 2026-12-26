# FRIDAY — Skills and Agents

**Current shipping version: 1.3.5.7**

This is the one place that lists every skill and system agent FRIDAY ships, and says how she and her agents use them. It is for the owner who wants to know what a spoken or typed request can reach, and for anyone writing a skill of their own. The list at the bottom is generated from the manifests on disk by `npm run docs:sync`; do not edit it by hand. Feature-by-feature detail and the research record are in [FRIDAY_FEATURES.md](FRIDAY_FEATURES.md), the buttons are in [FRIDAY_USER_GUIDE.md](FRIDAY_USER_GUIDE.md), and the JSON format for importing a skill of your own is in [FRIDAY_IMPORT_FORMAT.md](FRIDAY_IMPORT_FORMAT.md).

**Contents:** [How skills work](#how-skills-work) · [How FRIDAY chooses skills](#how-friday-chooses-skills) · [How agents use skills](#how-agents-use-skills) · [Managing skills](#managing-skills) · [The complete list](#the-complete-list)
## How skills work

- A skill is a small pure function that runs in the sandbox: offline, no files, no processes, `safe`, no permission. The nine native ones run in `electron/skills.cjs` instead and may reach the web, files or the PC: the five in `skills/system/` and `web.read`, `web.search`, `docs.extract` and `tender.read` in `skills/core/`. Every skill listed here ships enabled, except `sandbox.run`, which stays off until you enable it.
- A **tool-rich skill** holds several related tools. A request that names one tool runs it. Otherwise every tool whose topic fits the words runs, the first answer leads and the others are listed under `also`. `part` picks one tool. A tool with nothing to do answers "not for this request" and is left out of the answer.
- A **template skill** is a ready outline for a job (a cover letter, a meal plan, a code review). The shipped workflows call them by id, so they stay separate.
- Every skill that ships lies in `skills/core/` (the five native ones of the PC in `skills/system/`). `skills/custom/` is yours: what you add or edit goes there, and no update writes in it. An id from before (`skills/custom/<name>`) still finds the skill.
- Manifests carry optional `triggers`, the phrases that should reach the skill.

## How FRIDAY chooses skills

1. Skill management first: "what skills do you have", "disable the secret scan skill" (tool names and trigger phrases count as names), "install skills from <GitHub link>". Changes wait for your approval.
2. Then the skill router. A skill is reached by its name, an id, a trigger phrase, or enough of its own words. Only enabled `safe` skills run on their own.
3. One clear request runs one skill. Two clear requests ("scan this text for secrets and what is my bmi") run both, best first, up to three. "then", "also", "along with" chain several.
4. A skill that had nothing to do is dropped, and the turn goes on as normal chat.

## How agents use skills

- An agent without code of its own runs the skills its manifest names (a small team of tools) and answers from all of their results; skills that did not apply are listed apart and never make the agent look broken.
- A manifest entry can also be `category:<name>` (every enabled skill of that category) or `*` (every enabled skill). The skill router then picks the best few for the prompt, so an agent can own a whole shelf and use several skills at once.
- A skill you switch off is not run by any agent.
- Background agents in `agents/core/` keep their own code and stay off until you turn them on.

## Managing skills

On the Skills page: install (Marketplace, GitHub, zip, folder, git URL), enable, disable, test, remove (installed ones only). In chat: list, explain, enable, disable, remove, install from a GitHub link, each behind the same approval gate.

## The complete list

<!-- docs-engine: generated skill list. Edit scripts/docs-engine.cjs, not this. -->

91 skills ship in `skills/core/`: 42 tool-rich skills and 49 template skills; 20 system agents in `agents/system/` use them.

### Tool-rich skills

| Skill | Id | Category | Tools inside | Phrases that reach it |
| --- | --- | --- | --- | --- |
| Business papers | `business-papers` | law | Contractor kickoff checklist, Invoice terms bullets, IP inventory template, Recording-consent note, Privacy-notice headings, Records retention table, RFP clarifying questions | payment terms, invoice terms, privacy notice, privacy policy likho, write a privacy policy, contractor checklist |
| Date and time tools | `cal-date-time` | calendar | Hours between two times, Date calculator, Working days, Age calculator, Timestamp converter, Time zone converter, Time difference with cities | days between, working days, workdays, business days, date of birth, birthday |
| Calendar and planner | `cal-planner` | calendar | Calendar event file, Day planner blocks, Cron explainer, Timebox plan | ics file, calendar file, calendar event, cron, crontab, cron schedule |
| Code change kit | `code-change-kit` | coding | API contract checklist, Changelog drafter, Commit message drafter, Dependency list summarizer, Diff stats summarizer, gitignore coverage notes, Pull-request checklist, SemVer bump suggestion, Test-case prompt builder | commit message, changelog draft, changelog from, semver, next version, version bump |
| Code review helper | `code-review` | developer | TypeScript any finder, Branch-complexity hotspots, Environment-variable audit, Error-handling taxonomy, License header check, Naming consistency notes, OWASP-inspired static checklist, Performance checklist, Refactor planning notes, SQL review checklist, Stale comment finder, TODO triage | code review helper, code review, review this code, review my code, sql review, refactor plan |
| Contract red flags | `contract-redflags` | law | NDA section outline | contract dekho, review contract, check contract, contract red flags, nda, non-disclosure |
| Extract and compare | `dat-extract-tools` | data | Extract entities, List compare, Frequency count, Key-value to JSON | extract emails, extract links, extract phone numbers, find all, compare lists, common items |
| Table and statistics | `dat-table-tools` | data | CSV profile, Table converter, Number statistics, CSV to Markdown, Column summary, Repeated ids, Histogram, Compare two id lists, Empty cells, Moving average, Outliers by z-score, Step by step change, Column types | csv columns, tsv table, markdown table, convert table, column types, statistics |
| Command and Windows help | `dev-command-help` | dev | Command explainer, Git recipes, Windows reference | explain command, explain this command, this command, what does this command do, git undo, undo last commit |
| Decode and hash | `dev-decode-tools` | dev | Token decoder, UUID inspector, Hash check, New UUID | jwt, base64, decode token, uuid, guid, sha256 |
| Encode and numerals | `dev-encode-tools` | dev | Text encoder, Roman numerals, Number words | url encode, url decode, base64 encode, encode base64, html entities, hex encode |
| JSON tools | `dev-json-tools` | dev | JSON repair, JSON path query, JSON keys | json, repair json, fix json, json path, jq, json repair |
| Project file checks | `dev-project-checks` | dev | Env file audit, Commit message lint, Version compare | .env, dotenv, env file, commit message, conventional commit, compare version |
| Regex and diff | `dev-text-tools` | dev | Regex tester, Text diff, Regex explainer | regex, regular expression, text diff, compare two texts, text difference, regex tester |
| Text tools | `doc-text-tools` | doc | Text cleaner, Word count and reading time, Naming case converter, Markdown contents list, Checklist from text, Safe file name | word count, reading time, character count, snake case, camel case, kebab case |
| Writing analysis | `doc-writing-analysis` | writing | SEO on-page check, Meeting actions, Readability, Summary, Keywords, Cliche hunt, Quotes in a text, Reading ease | readability, reading level, flesch, keywords, key terms, summarize |
| Investment and tax | `fin-invest-tax` | finance | CAGR and ROI, Break-even, Inflation, India income tax, CAGR, Growth year by year | cagr, roi, return on investment, break even, inflation, purchasing power |
| Health and fitness | `health-calc` | health | BMI, Calories, Heart-rate zones, Running pace, Water intake | bmi, body mass index, calorie, calories, bmr, tdee |
| Home planner | `home-planner` | home | Appliance lifespan notes, Budget envelopes, Weekly chore roster, Cleaning cadence, Trip packing list, Plant watering table, Water-use sketch | chore roster, chores roster, cleaning schedule, cleaning cadence, budget envelopes, money envelopes |
| Finance calculator | `in-finance-calc` | india | EMI calculator, Fixed deposit calculator, Recurring deposit and PPF, Bill splitter, Percentage calculator | emi, sip, loan emi, lumpsum, fixed deposit, fd maturity |
| GST and invoice | `in-tax-invoice` | india | GST calculator, Invoice total, Rupees in words | gst, cgst, sgst, igst, invoice, rupees in words |
| Job application kit | `job-application-kit` | career | 30-60-90 outline, About-section blurb, Cover letter skeleton, Portfolio outline, Reference request draft, STAR resume bullet, STAR story expander | cover letter, tailor my resume, resume bullet, my resume, mera resume, resume banao |
| Kitchen helper | `kitchen-helper` | cooking | Baker's percentages, Cook-time sketch, Recipe grocery merge, Leftover idea list, Seven-day meal slots, Mise en place list, Recipe scaler, Spice pairing notes, Pantry substitution notes, Servings split, Leftover meal slots, Pantry grocery merge | recipe scaler, scale recipe, scale the recipe, meal plan, meal slots, weekly menu |
| Lesson from a chapter | `lesson-from-chapter` | study | Text concept map, Cornell notes split, Flashcards from pairs, Glossary builder, Quiz stubs from bullets | chapter padhao, chapter notes, teach me this chapter, notes from this chapter, cornell notes, concept map |
| Trip and home cost | `life-calc` | life | Trip cost, Electricity cost, Walking time, Trip budget a day, Tip table, Packing weight | trip cost, fuel cost, petrol cost, mileage, road trip, electricity bill |
| Market study numbers | `market-study` | markets | Portfolio allocation mixer, Beta and volatility glossary, Bollinger band explainer, Break-even after costs, Candlestick pattern explainer, Dollar-cost average schedule, Dividend yield calculator, Trade expectancy math, MACD explainer, Max drawdown from a curve, Order-type glossary, P/E and PEG helper, Position size calculator, Two-series return correlation, Risk/reward ratio, RSI formula explainer, Sharpe ratio from returns, Simple moving average, Support and resistance from highs/lows, Tax-lot terminology | rsi, macd, bollinger, moving average, sma, max drawdown |
| Math tools | `math-tools` | math | Calculator, Number theory, Combinatorics, Equation solver, Geometry, Fractions and ratios | calculator, square root, gcd, hcf, lcm, prime number |
| Meeting notes summariser | `meeting-notes` | productivity | Minutes heading set | meeting notes summariser, meeting notes, minutes of meeting, meeting minutes, action items, meeting transcript |
| Message writer | `message-writer` | communication | Thank you message, Apology message, Polite chase email, Email draft from bullets, Follow-up email, Intro blurb, Meeting request draft, Short async update, Stand-up status | write a mail, write an email, write a mail to, draft an email, draft a message, email draft |
| Mock interview | `mock-interview` | career | Interview question list | mock interview, interview lo, interview practice, interview questions, interview ki taiyari, interview prep |
| Offer comparison India | `offer-comparison-india` | career | Job compare table, Offer review questions | job offers, job offer, compare offers, kaunsa offer, offer letter, कौन सा ऑफर |
| Unit and size converter | `ops-convert` | ops | Unit converter, Data size converter, Download time, Number base converter, Site units, Kitchen units | unit converter, unit conversion, convert units, data size, gib, download time |
| File and path check | `ops-file-path-check` | ops | File type check, Windows path check | file extension, double extension, windows path, path too long, reserved name, is this file safe |
| Log and error doctor | `ops-log-doctor` | ops | Log triage, Exit code decoder | exit code, error code, errorlevel, return code, log triage, analyze log |
| Network lookup | `ops-network-tools` | ops | Port lookup, IP address inspector, CIDR calculator, HTTP status explainer | port number, what port, which port, ip address, private ip, subnet |
| Rent agreement review | `rent-agreement-review` | law | Rental question list | rent agreement, rental agreement, lease agreement, leave and licence, kiraya agreement, kiraye ka agreement |
| Content safety scan | `saf-content-scan` | safety | Secret scan, PII redactor, Injection scan | for secrets, api keys, redact, personal data, pii, prompt injection |
| Link safety check | `saf-link-check` | safety | Link risk check, URL cleaner, Scam message check | phishing, suspicious link, is this link safe, clean url, tracking parameters, utm |
| Site papers | `site-papers` | construction | Daily site log template, Project phase checklist, RFI and submittal checklist, Electrical isolation checklist, General site safety checklist, Working-at-height checklist, Change-order fields | site log, daily site report, site diary, rfi, change order, variation order |
| Site quantity estimator | `site-quantity-estimator` | construction | Brick and block count, Concrete volume estimator, Material cost rollup, Drywall sheet count, Excavation volume, Formwork area takeoff, Lumber cut list, Paint coverage estimator, Rebar length takeoff, Roofing squares estimator, Slope and grade calculator, Simple span educational aid, Stair rise/run helper, Tile quantity with waste, Waste factor planner | concrete volume, concrete for, cement bags, brick count, bricks for, eent lagegi |
| Study tools | `study-tools` | study | Spaced repetition, Grade converter, Exam plan, Pomodoro plan, Pomodoro blocks, Review dates | spaced repetition, flashcard, sm-2, cgpa, gpa, percentage to cgpa |
| Wellbeing planner | `wellbeing-planner` | health | First-aid kit checklist, Food-label decode, Habit tracker grid, Hydration reminder math, Screen-break schedule, Sleep-debt sketch, Stretch sequence, Symptom log template, Vaccine record template, Workout split template | sleep debt, workout split, workout plan, stretch sequence, stretching routine, screen break |

### Template skills

#### creator (2)

| Skill | Id | What it does |
| --- | --- | --- |
| Shorts from long video | `shorts-from-long` | Finds the parts of a long video that stand alone and prepares them as shorts |
| YouTube video kit | `youtube-video-kit` | Topic to hook, timed script, shots, five titles, description, tags and chapters |

#### data (2)

| Skill | Id | What it does |
| --- | --- | --- |
| Data story | `data-story` | Turns a table into three findings with charts, numbers and honest caveats |
| Spreadsheet detective | `spreadsheet-detective` | Finds why a sheet is wrong: text numbers, broken totals, doubles, mixed dates |

#### developer (5)

| Skill | Id | What it does |
| --- | --- | --- |
| API builder | `api-builder` | Designs an API contract first, checks it, then builds handler, tests and errors |
| Bug hunter | `bug-hunter` | Finds a bug the calm way: reproduce, halve, one cause, smallest fix, a test |
| Color contrast | `dev-color-contrast` | WCAG contrast ratio of two colors |
| Release guide | `release-checklist` | Gets a version out safely: number, notes, checks and the way back |
| Repo onboarding | `repo-onboarding` | Gets you into a new code base: run it, map it, make a first safe change |

#### documents (4)

| Skill | Id | What it does |
| --- | --- | --- |
| Extract document text | `docs.extract` | Read real text and rows out of CSV, XLSX, DOCX and text-based PDFs, or pasted document text. |
| Exam form photo kit | `exam-form-photo-kit` | Makes a photo, signature or PDF fit an Indian exam or government form to the exact KB and pixels. |
| Government form helper | `govt-form-helper` | Prepares the papers for common Indian government forms. |
| Read a tender | `tender.read` | Extract stated tender/RFP clauses (scope, eligibility, deadline, BOQ) from a document, URL or pasted text. |

#### finance (7)

| Skill | Id | What it does |
| --- | --- | --- |
| Capital gains India | `capital-gains-india` | Works out Indian capital gains from a broker CSV or one property sale. |
| Family budget reset | `family-budget-reset` | Finds where a family's money goes from two or three months of bank or UPI statements, ties the sums, names the five largest leaks and makes a budget for next month. |
| Freelancer tax and GST | `freelancer-tax-gst` | Answers a freelancer's or small business owner's tax questions in India with dated limits. |
| Insurance policy reader | `insurance-policy-reader` | Reads an Indian health or other insurance policy and tells what it really covers. |
| Income tax return prep | `itr-prep-india` | Prepares an Indian income tax return without filing it. |
| Loan prepay advisor | `loan-prepay-advisor` | Shows what a loan prepayment really saves in India. |
| Salary slip explainer | `salary-slip-explainer` | Explains an Indian payslip or CTC in plain words. |

#### health (1)

| Skill | Id | What it does |
| --- | --- | --- |
| Health report explainer | `health-report-explainer` | Explains a lab report by its own ranges and prepares questions for the doctor |

#### india (1)

| Skill | Id | What it does |
| --- | --- | --- |
| Indian ID check | `in-id-check` | Check PAN, GSTIN, IFSC, UPI, Aadhaar numbers |

#### language (1)

| Skill | Id | What it does |
| --- | --- | --- |
| Hinglish detector | `lang-hinglish-detect` | Detect Hindi, Hinglish or English language |

#### law (2)

| Skill | Id | What it does |
| --- | --- | --- |
| Consumer complaint | `consumer-complaint` | Builds an Indian consumer complaint step by step with dates. |
| RTI writer | `rti-writer` | Writes a precise Right to Information application and the first appeal in India. |

#### office (2)

| Skill | Id | What it does |
| --- | --- | --- |
| Action tracker | `off-action-tracker` | Reads tasks out of notes: who, by when, how far, the late ones first |
| Meeting agenda | `off-agenda-builder` | Shares the minutes of a meeting among its topics, decisions first |

#### reasoning (5)

| Skill | Id | What it does |
| --- | --- | --- |
| Decision coach | `decision-coach` | Takes a hard choice from fog to a decision: options, doubts, effects, a record |
| Goal planner | `goal-planner` | Turns a wish into a goal with numbers, a habit, the people it needs and a pace check |
| Risk review | `risk-review` | Looks for trouble before it comes, ranks it, and learns from what went wrong |
| Priority sorter | `rsn-eisenhower` | Sorts tasks into now, give it a day, hand over and drop |
| Option scores | `rsn-weighted-score` | Adds up options against what matters and says what would turn the result |

#### research (2)

| Skill | Id | What it does |
| --- | --- | --- |
| Literature review | `literature-review` | Takes 10 to 30 papers to a search log, a matrix, the gaps and a clean source list |
| Research paper reader | `research-paper-reader` | Reads a paper in three passes: what it claims, what backs it, what to doubt |

#### safety (2)

| Skill | Id | What it does |
| --- | --- | --- |
| Cyber fraud first hour | `cyber-fraud-first-hour` | Guides the first hour after money was stolen by UPI, card, net banking or a scam call in India. |
| Password strength check | `saf-password-check` | Rate a password without ever repeating it |

#### security (2)

| Skill | Id | What it does |
| --- | --- | --- |
| Digital safety check | `digital-safety-check` | Makes phone, PC and accounts safe in the right order: codes, locks, updates, sharing |
| Backup rule check | `sec-backup-321` | Holds your backup places against the 3-2-1 rule and names what is missing |

#### study (3)

| Skill | Id | What it does |
| --- | --- | --- |
| Answer writing coach | `answer-writing-coach` | Marks an exam answer against a rubric, shows what lost marks and writes a better version |
| Doubt solver | `doubt-solver-steps` | Solves a maths or physics doubt step by step, hint first, and checks the answer |
| Exam war plan | `exam-war-plan` | Turns a syllabus and an exam date into a dated plan that fits your real hours |

#### travel (2)

| Skill | Id | What it does |
| --- | --- | --- |
| Trip planner India | `trip-planner-india` | Plans real days for a trip: opening hours, travel time, rain, cost, papers, packing |
| Traveller phrases | `trv-phrase-card` | Ten sentences for a trip in thirteen languages, with how to say them |

#### web (2)

| Skill | Id | What it does |
| --- | --- | --- |
| Read a page | `web.read` | Open a URL and return its readable text and links through FRIDAY's built-in browser engine. |
| Web search | `web.search` | Search the public web and return ranked titles, URLs and snippets through FRIDAY's built-in browser engine. |

#### work (2)

| Skill | Id | What it does |
| --- | --- | --- |
| Negotiation coach | `negotiation-coach` | Prepares a salary, rent, price or hard talk: range, first line, steps, role play |
| Presentation builder | `presentation-builder` | Builds a deck from the story up: one claim a slide, notes, and a check before it is made |

#### writing (2)

| Skill | Id | What it does |
| --- | --- | --- |
| Hindi and Hinglish writer | `hindi-hinglish-writer` | Writes natural Hindi or Hinglish in the right tone, letters and applications too |
| Writing coach | `writing-coach` | Outlines, tightens and sharpens your text: headlines, blurbs, FAQs, letters, memos |

### System agents (`agents/system/`)

| Agent | Id | Skills it uses |
| --- | --- | --- |
| Researcher | `Answers from the web with sources` |  |
| Security Guard | `Checks files, links, messages and this PC` | `saf-link-check`, `saf-content-scan`, `saf-password-check` |
| PC Mechanic | `Finds out what is wrong with this PC` | `ops-log-doctor` |
| Paperwork Helper | `Forms, applications and agreements` |  |
| Money Keeper | `Keeps the owner's books` |  |
| File Librarian | `Keeps the owner's folders in order` |  |
| Checker | `Looks at another agent's result with fresh eyes` | `saf-content-scan` |
| Job Hunter | `Matches jobs to the owner's resume` |  |
| Travel Planner | `Plans trips from real distances and weather` | `category:travel` |
| Creator Producer | `Prepares a video for publishing` |  |
| Tax and GST Clerk | `Prepares tax and GST figures` | `in-tax-invoice`, `fin-invest-tax`, `in-id-check`, `in-finance-calc` |
| Site and Tender Engineer | `Quantities, bills and tender papers` |  |
| Data Analyst | `Reads a sheet and says what stands out` |  |
| Chief of Staff | `Runs the owner's day` |  |
| Everyday Helper | `Sums, dates, home, health and thinking` | `*` |
| Study Coach | `Teaches, tests and plans revision` |  |
| Automation Builder | `Turns a repeated chore into steps` |  |
| Document Maker | `Turns notes into finished documents` |  |
| Repo Watcher | `Watches the owner's GitHub repository` |  |
| Software Engineer | `Works on a project in small checked steps` | `dev-json-tools`, `dev-text-tools`, `dev-decode-tools`, `dev-project-checks`, `dev-command-help`, `category:coding`, `category:developer` |

<!-- docs-engine: end generated skill list -->
