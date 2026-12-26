// Turns points into questions for records and lays out the application, or gives the appeal dates of one already sent.
import { addDays, dates, given, longDate, plain, say, stop } from "./words.mjs";
import law from "../references/rti-rules.json" with { type: "json" };

const input = given();
const said = String(input.prompt ?? "");
const text = plain(said);
const today = input.today || new Date().toISOString().slice(0, 10);
const appeal =
  input.appeal ??
  /appeal|no (?:reply|answer)|jawab nahi|answer nahi|apeel|अपील|जवाब नहीं/.test(text);
if (appeal) datesOfAppeal();
else application();

function datesOfAppeal() {
  const filed = input.filed || dates(said)[0];
  const answered = input.answered || dates(said)[1] || null;
  if (!filed) stop("I need the day the RTI application was received (for example 05/11/2026).");
  const due = addDays(filed, law.answerDays);
  const from = answered && answered < due ? answered : due;
  const last = addDays(from, law.firstAppealDays);
  const waiting = !answered && today <= due;
  say({
    answer: waiting
      ? `The answer is due by ${longDate(due)}. If none comes, the first appeal can go in from the next day until ${longDate(last)}.`
      : today > last
        ? `The first appeal was due by ${longDate(last)}. It can still go in with the reason for the delay (section 19(1)); the officer may accept it.`
        : `File the first appeal by ${longDate(last)}, free of charge at central offices.`,
    applicationReceived: filed,
    answerDue: due,
    ...(answered ? { answered } : {}),
    firstAppealBy: last,
    appealDecidedBy: `within ${law.firstAppealDecision[0]} days, at most ${law.firstAppealDecision[1]}`,
    secondAppeal: `within ${law.secondAppealDays} days of the first appeal's decision (or of the day it was due), to the Information Commission`,
    firstAppeal: [
      "To: The First Appellate Authority, [public authority]",
      "Subject: First appeal under section 19(1) of the RTI Act 2005",
      "",
      `1. My application was received on ${longDate(filed)} [registration number].`,
      answered
        ? `2. The answer of ${longDate(answered)} is incomplete or wrong in this: [point number and what is missing].`
        : `2. No answer came within ${law.answerDays} days, by ${longDate(due)}. That counts as a refusal (section 7(2)).`,
      "3. I ask that the full information be given free of charge (section 7(6)) and by a fixed day.",
      "",
      "Enclosed: copy of the application, proof of fee and of sending, the answer if any.",
      "[Name, address, date, signature]",
    ].join("\n"),
    rulesCheckedAt: law.checkedAt,
  });
}

/** How many words say what it is about; "please help me with this" has none. */
function subjectWords(line) {
  const filler =
    /^(?:please|help|me|my|i|we|with|this|that|it|a|an|the|to|for|of|on|about|want|need|thing|something|some|do|is|was|write|make|give|tell|friday|mujhe|mera|meri|hai|karo|kar|do|chahiye|madad|kuch|ye|yeh|ek|ke|ki|ka|par|मुझे|मदद|चाहिए|करो|कुछ|यह|है|का|की|के|पर)$/i;
  return (line.match(/[\p{L}\p{M}\p{N}]+/gu) || []).filter((word) => !filler.test(word)).length;
}

function application() {
  const raw = Array.isArray(input.points)
    ? input.points.map(String)
    : said.split(/\n|;|(?<=\?)\s+/);
  const lead =
    /^\s*(?:please|friday|write|draft|make|mujhe|ek|an?)?\s*(?:ek\s+|an?\s+)?rti\s*(?:application|likho|likhni hai|likh do|banao|draft|write|letter)?\s*(?:about|for|on|ke liye|ki|:|-)*\s*|आरटीआई\s*(?:लिखो|बनाओ|लिख दो)?/i;
  // "sadak ke kaam par rti likho": the order stands at the end in Hindi.
  const tail =
    /(?:\s+(?:par|pe|ke baare me(?:in)?|ke liye|ki|ka|पर|के बारे में|के लिए|की|का))?\s*(?:ek\s+)?(?:\brti|आरटीआई)\s*(?:application\s*)?(?:likho|likhni hai|likh do|banao|daalni hai|लिखो|लिख दो|लिखनी है|बनाओ|डालनी है)?\s*$/i;
  const points = raw
    .map((one) =>
      one
        .replace(lead, "")
        .replace(/^\s*(?:\d+[.)]|[-*•])\s*/, "")
        .replace(tail, "")
        .trim(),
    )
    .filter((one) => subjectWords(one) >= 2)
    .slice(0, 12);
  if (!points.length)
    stop(
      "I need what you want to know: the office, the subject and the period (for example: repair of the road in ward 12 since April 2025).",
    );
  // "nagar nigam jaipur se ...": the office that is named stands at the head of the letter.
  const officeSaid =
    /((?:nagar nigam|nagar palika|gram panchayat|zila parishad|municipal corporation|collectorate|tehsil|railway|pwd|rto|electricity board|jal board|police station|नगर निगम|नगर पालिका|ग्राम पंचायत|जिला परिषद|तहसील)(?:\s+(?!se\b|ka\b|ki\b|ke\b|me\b|mein\b|for\b|about\b|से|का|की|के|में)[\p{L}\p{M}]+){0,2})/iu.exec(
      points.join(" "),
    )?.[1];
  const office = String(input.office || officeSaid || "[public authority]");
  const period = String(input.period || "[from day to day]");
  const notes = [];
  const questions = points.map((point, index) => {
    const opinion =
      /^(?:why|kyun?|kyo|क्यों)\b|\bwhy\b|kyun?\b|क्यों|do you think|is it (?:right|fair|legal)|should|sahi hai/i.test(
        point,
      );
    const subject = point
      .replace(/[?।.]+$/, "")
      .replace(/^(?:why|when|how much|how many|what|is|was|are|were|has|have|did|do|does)\s+/i, "")
      .replace(/^(?:is|was|are|were|has|have|did|the)\s+/i, "")
      .trim();
    if (opinion)
      notes.push(
        `Point ${index + 1} asked for a reason or an opinion: an office must give only records, so it now asks for the file that holds the reason.`,
      );
    return opinion
      ? `Certified copies of the note sheets, orders and correspondence that record the reasons in this matter: ${subject}.`
      : /\b(?:copy|copies|list|number of|status|details of|record|file|amount)\b/i.test(point)
        ? `${point[0].toUpperCase()}${point.slice(1).replace(/[?।.]+$/, "")}.`
        : `Certified copies of the records that show this: ${subject} (orders, bills, measurement books, work completion and inspection reports, as they exist).`;
  });
  const letter = [
    `To: The Public Information Officer, ${office}`,
    "Subject: Request for information under section 6(1) of the Right to Information Act 2005",
    "",
    `Period: ${period}`,
    "Please give me the following from the records you hold:",
    ...questions.map((question, index) => `${index + 1}. ${question}`),
    "",
    "If a part lies with another office, please transfer that part within five days (section 6(3)) and tell me.",
    "If a part is refused, please name the clause, the reason and the appellate authority (section 7(8)).",
    `Fee of ₹${law.feeCentral} paid by [portal, postal order number]. I ask for the answer by [e-mail / post].`,
    "I am a citizen of India.",
    "",
    "[Name, address, telephone, date, signature]",
  ].join("\n");
  const count = letter.split(/\s+/).length;
  if (count > law.wordLimit)
    notes.push(
      `The text has ${count} words; central rules allow ${law.wordLimit} without the address.`,
    );
  if (
    /(?:officer|employee|teacher|neighbou?r|person)'?s? (?:salary|address|marks|medical|property)|asset|service book/i.test(
      points.join(" "),
    )
  )
    notes.push(law.privacyRule.text);
  say({
    answer: `RTI application with ${questions.length} ${questions.length === 1 ? "point" : "points"} is ready. Fee ₹${law.feeCentral} at central offices (states differ); the answer is due ${law.answerDays} days after they receive it.`,
    letter,
    notes,
    ifSentToday: {
      answerDue: addDays(today, law.answerDays),
      firstAppealUntil: addDays(today, law.answerDays + law.firstAppealDays),
    },
    whereToSend: `Central: ${law.portal}. State: the state's own RTI portal or by registered post.`,
    rulesCheckedAt: law.checkedAt,
  });
}
