// FRIDAY · skill: wellbeing-planner
// Everyday health planning: sleep, water, breaks, stretching, a training week, a food label, logs to fill in and a first
// aid box. Not a doctor: signs of an emergency always come first. What is said here stays on this PC. Runs in the sandbox, offline.
import { number, plain, round } from "./lib/words.mjs";
import { need, numbersOf, skillOf } from "./lib/parts.mjs";

const NOTE = "General guidance for healthy adults, not medical advice.";
const table = (head, rows) =>
  [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");
const afterColon = (input, raw) =>
  input.text !== undefined
    ? String(input.text)
    : raw.includes(":")
      ? raw.slice(raw.indexOf(":") + 1)
      : "";
const clock = (minutes) =>
  `${String(Math.floor((((minutes % 1440) + 1440) % 1440) / 60)).padStart(2, "0")}:${String((((minutes % 1440) + 1440) % 1440) % 60).padStart(2, "0")}`;
const URGENT =
  /chest pain|seene me(?:in)? dard|can'?t breathe|saans nahi|unconscious|behosh|stroke|slurred|suicid|heavy bleeding|sudden (?:weakness|numbness)|severe (?:bleeding|burn)|poison(?:ed|ing)|zeher|zehar|snake ?bite|saap ne k[aā]t|सीने में दर्द|साँस नहीं|सांस नहीं|बेहोश|ज़हर|जहर|साँप ने काट|सांप ने काट/;
/** Words of somebody who thinks of ending his life, in the ways it is said. The person comes first, then the number. */
const DESPAIR =
  /suicid|want to die|wanna die|kill my ?self|end my life|hurt(?:ing)? my ?self|no reason to live|don'?t want to live|do not want to live|better off dead|\bmar ?jaa?na chahta|\bmarna chaht|mar jau|jeena nahi|jeene ka man nahi|khudkushi|aatm ?hatya|apni jaan (?:le|de)|मर जाना चाह|मरना चाह|मर जाऊ|जीना नहीं|जीने का मन नहीं|आत्महत्या|ख़ुदकुशी|खुदकुशी|अपनी जान (?:ले|दे)/;

const PARTS = [
  {
    id: "urgent",
    gate: new RegExp(`${URGENT.source}|${DESPAIR.source}`),
    run(_input, text) {
      if (DESPAIR.test(text))
        return {
          ok: true,
          answer:
            "I am glad you said it. You do not have to carry this alone: call Tele-MANAS now, 14416 or 1800-891-4416, free, day and night, in Hindi, English and your own language. If you could act on it in the next minutes, call 112, put what could hurt you out of reach, and go to somebody near you or ring one person you trust and say just this: I need you here.",
          urgent: true,
          private: true,
        };
      return {
        ok: true,
        answer:
          "This can be an emergency: call 112 or 108 now, do not drive yourself, and stay with somebody. For thoughts of hurting yourself: Tele-MANAS 14416, day and night, free.",
        urgent: true,
      };
    },
  },
  {
    id: "sleep",
    was: ["hlt-sleep-debt"],
    gate: /sleep|neend|\bnind\b|नींद|\bsoya\b|\bsona chahiye/,
    run(input, text, raw) {
      const target =
        number(input.target) ??
        number(/(?:target|goal|need)\D{0,10}(\d+(?:\.\d+)?)/.exec(text)?.[1]) ??
        8;
      const wake = /(?:wake|uthna|get up|alarm)\D{0,12}(\d{1,2})(?::(\d{2}))?\s*(am|pm|baje)?/.exec(
        text,
      );
      const source =
        afterColon(input, raw) ||
        // "5 ghante 6 ghante 4 ghante": the word between the numbers says nothing new.
        (/(\d+(?:\.\d+)?)(?:[\s,]+\d+(?:\.\d+)?)+/.exec(
          text.replace(/\b(?:hours?|ghante|ghanta|hrs?|aur|and|phir)\b/g, " "),
        )?.[0] ??
          "");
      const hours = numbersOf(input.hours ?? (source || undefined), "").filter(
        (one) => one >= 0 && one <= 24,
      );
      if (hours.length >= 2) {
        const short = hours.reduce((sum, one) => sum + Math.max(0, target - one), 0);
        const net = hours.reduce((sum, one) => sum + target - one, 0);
        const mean = hours.reduce((a, b) => a + b, 0) / hours.length;
        return {
          ok: true,
          answer:
            `${hours.length} nights, ${round(mean)} hours on average against ${target}: ${net > 0 ? `${round(net)} hours short in all` : "no debt"}. ${net > 0 ? `Pay it back with ${Math.min(90, Math.max(30, Math.round(((net / 7) * 60) / 15) * 15))} minutes earlier to bed for some days, not with one long morning.` : ""}`.trim(),
          average: round(mean),
          target,
          debt: round(Math.max(0, net)),
          shortNights: hours.filter((one) => one < target - 1).length,
          shortHours: round(short),
          note: NOTE,
        };
      }
      if (wake) {
        const at =
          (Number(wake[1]) % 12) * 60 + Number(wake[2] ?? 0) + (wake[3] === "pm" ? 720 : 0);
        const times = [6, 5, 4].map((cycles) => ({
          sleepBy: clock(at - cycles * 90 - 15),
          hours: cycles * 1.5,
        }));
        return {
          ok: true,
          answer: `To wake at ${clock(at)}: lights out at ${times[0].sleepBy} (9 h) or ${times[1].sleepBy} (7.5 h), with 15 minutes to fall asleep.`,
          times,
          note: NOTE,
        };
      }
      return need(
        "hours",
        "I need your hours of the last nights, for example: sleep 6, 7, 5.5, 8, 6; or when you wake up.",
      );
    },
  },
  {
    id: "water",
    was: ["hlt-hydration-plan"],
    gate: /hydrat|drink.*water|water.*(?:drink|a day)|paani p|pani p|kitna paani|पानी पी|कितना पानी|(?:paani|pani) kitna (?:p|chahiye)|पानी कितना/,
    fields: ["kg"],
    run(input, text) {
      const kg = number(input.kg) ?? number(/(\d+(?:\.\d+)?)\s*(?:kg|kilo|किलो)/.exec(text)?.[1]);
      if (!kg)
        return need(
          "kg",
          "I need your weight, for example: how much water should I drink at 70 kg.",
        );
      if (kg < 20 || kg > 250)
        return { ok: false, error: "The weight must be between 20 and 250 kg." };
      const hot = /hot|garmi|summer|sport|gym|workout|गर्मी/.test(text);
      const ml = Math.round((kg * 35 * (hot ? 1.2 : 1)) / 50) * 50;
      const glasses = Math.ceil(ml / 250);
      const step = Math.max(45, Math.floor((14 * 60) / glasses / 15) * 15);
      return {
        ok: true,
        answer: `About ${round(ml / 1000)} litres a day${hot ? " on hot or active days" : ""}, food and tea included in part: ${glasses} glasses of 250 ml, one about every ${step} minutes from 07:00.`,
        litres: round(ml / 1000),
        glasses,
        everyMinutes: step,
        note: `${NOTE} With heart or kidney disease the doctor sets the amount.`,
      };
    },
  },
  {
    id: "breaks",
    was: ["hlt-screen-break"],
    gate: /screen break|eye break|20.?20.?20|break schedule|aankh|आँख|break ka schedule/,
    fields: ["minutes"],
    run(input, text) {
      const hours = number(/(\d+(?:\.\d+)?)\s*hours/.exec(text)?.[1]);
      // "9 to 6": the working day itself is the length.
      const day =
        /(\d{1,2})(?::\d{2})?\s*(am|pm)?\s*(?:to|se|-|से)\s*(\d{1,2})(?::\d{2})?\s*(am|pm)?/.exec(
          text,
        );
      const span = day ? ((Number(day[3]) - Number(day[1]) + 12) % 12 || 12) * 60 : null;
      const minutes =
        number(input.minutes) ??
        span ??
        (hours ? hours * 60 : number(/(\d+)\s*(?:min|minutes)/.exec(text)?.[1]));
      if (!minutes || minutes < 20)
        return need(
          "minutes",
          "I need how long you work, for example: screen break schedule for 3 hours from 9:30.",
        );
      const from = day
        ? /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/.exec(day[0])
        : /(?:from|se|at|start)\D{0,6}(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/.exec(text);
      const start = from
        ? (Number(from[1]) % 12) * 60 +
          Number(from[2] ?? 0) +
          (from[3] === "pm" || (!from[3] && Number(from[1]) === 12)
            ? 720
            : !from[3] && Number(from[1]) > 12
              ? 720
              : 0)
        : 0;
      const rows = [];
      for (let at = 20; at < minutes; at += 20)
        rows.push({
          at: from ? clock(start + at) : `+${at} min`,
          what:
            at % 60 === 0
              ? "stand up and walk 5 minutes"
              : "look 20 feet (6 m) away for 20 seconds, blink",
        });
      const walks = rows.filter((row) => row.what.startsWith("stand")).length;
      return {
        ok: true,
        answer: `${minutes} minutes: ${rows.length - walks} eye breaks of 20 seconds and ${walks} walks of 5 minutes. ${rows
          .slice(0, 6)
          .map((row) => `${row.at} ${row.what.startsWith("stand") ? "walk" : "eyes"}`)
          .join(", ")}${rows.length > 6 ? " …" : ""}.`,
        breaks: rows,
        hint: "The Break and eye coach plugin can remind you by itself.",
        note: NOTE,
      };
    },
  },
  {
    id: "stretch",
    was: ["hlt-stretch-flow"],
    gate: /stretch|स्ट्रेच/,
    run(input, text) {
      const minutes =
        number(input.minutes) ?? number(/(\d+)\s*(?:min|minutes|मिनट)/.exec(text)?.[1]) ?? 8;
      const all = [
        ["Neck: ear to shoulder, both sides", 2, /neck|gardan|गर्दन/],
        ["Chest: hands on a door frame, step through", 1, /chest|shoulder|posture|kandh/],
        ["Upper back: hug yourself and round", 1, /back|peeth|kamar|पीठ|कमर/],
        ["Hip flexor: low lunge, both sides", 2, /hip|kamar|desk|कमर/],
        ["Hamstring: heel on a stool, back straight, both sides", 2, /hamstring|leg|pair|knee/],
        ["Calf: against the wall, both sides", 2, /calf|leg|run/],
        ["Wrist and forearm: palm away, both sides", 2, /wrist|typing|haath|keyboard/],
        ["Child's pose, slow breathing", 1, /relax|back|neend/],
      ];
      const asked = all.filter(([, , re]) => re.test(text));
      const order = [...asked, ...all.filter((one) => !asked.includes(one))];
      const seconds = Math.max(1, minutes) * 60;
      const flow = [];
      let used = 0;
      for (const [name, sides] of order) {
        const time = sides * 35;
        if (used + time > seconds) continue;
        flow.push({ move: name, seconds: time });
        used += time;
      }
      if (!flow.length) flow.push({ move: order[0][0], seconds });
      return {
        ok: true,
        answer: `${Math.round(used / 60)} minutes: ${flow.map((one) => `${one.move} (${one.seconds} s)`).join("; ")}. Hold 30 seconds, never bounce, stop when it hurts.`,
        flow,
        totalSeconds: used,
        note: NOTE,
      };
    },
  },
  {
    id: "training",
    was: ["hlt-workout-split"],
    gate: /workout (?:split|plan|week)|training (?:plan|week|split)|workout.*\d\s*days|gym plan|exercise plan|kasrat|वर्कआउट|व्यायाम/,
    fields: ["days"],
    run(input, text) {
      const days = number(input.days) ?? number(/(\d)\s*(?:days|x|times|din)/.exec(text)?.[1]);
      if (!days) return need("days", "How many days a week can you train (1 to 6)?");
      const n = Math.max(1, Math.min(6, Math.round(days)));
      const full = "Full body: squat, push-up or bench press, row, plank";
      const [push, pull, legs, upper, lower] = [
        "Push: chest, shoulders, triceps",
        "Pull: back, biceps",
        "Legs: squat, hinge, calves, core",
        "Upper body: press, row, shoulder press, pull-down",
        "Lower body: squat, hip hinge, lunge, core",
      ];
      const split = {
        1: [full],
        2: [full, full],
        3: [full, full, full],
        4: [upper, lower, upper, lower],
        5: [upper, lower, push, pull, legs],
        6: [push, pull, legs, push, pull, legs],
      }[n];
      const slots = {
        1: [2],
        2: [0, 3],
        3: [0, 2, 4],
        4: [0, 1, 3, 4],
        5: [0, 1, 2, 4, 5],
        6: [0, 1, 2, 3, 4, 5],
      }[n];
      const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
      const plan = names.map((day, at) => ({
        day,
        do: slots.includes(at) ? split[slots.indexOf(at)] : "rest or 30 minutes of walking",
      }));
      return {
        ok: true,
        answer: `${n} days: ${plan
          .filter((one) => !one.do.startsWith("rest"))
          .map((one) => `${one.day} ${one.do}`)
          .join(
            "; ",
          )}. Three sets of 8 to 12, two left in the tank; add weight when all sets reach 12.`,
        plan,
        note: `${NOTE} Aim at 150 minutes of brisk walking a week as well. New to it, over 40, or with an illness: ask a doctor first.`,
      };
    },
  },
  {
    id: "food-label",
    was: ["hlt-food-label"],
    gate: /food label|nutrition (?:label|facts)|\bkcal\b|per 100 ?g|label padho|लेबल/,
    run(input, text) {
      const body = plain(input.text ?? text);
      const get = (re) => {
        const hit = new RegExp(`(?:${re.source})[^\\d\\n]{0,24}(\\d+(?:\\.\\d+)?)`).exec(body);
        return hit ? Number(hit[1]) : null;
      };
      const kcal = get(/energy|calories|kcal/) ?? number(/(\d+(?:\.\d+)?)\s*kcal/.exec(body)?.[1]);
      const v = {
        kcal,
        protein: get(/protein/),
        carbs: get(/carbohydrates?|carbs/),
        sugar: get(/added sugars?/) ?? get(/sugars?/),
        fat: get(/total fat|(?<!saturated |trans )\bfat/),
        saturated: get(/saturated(?: fat)?/),
        sodium: get(/sodium/),
        fibre: get(/fib(?:re|er)/),
      };
      if (Object.values(v).filter((one) => one !== null).length < 2)
        return need(
          "text",
          "Give the values of the label per 100 g, for example: food label: energy 480 kcal, protein 7 g, sugar 22 g, fat 20 g, sodium 600 mg.",
        );
      // The limits of the UK traffic light for solid food, per 100 g.
      const high = [
        [v.sugar, 22.5, "sugar", "g"],
        [v.fat, 17.5, "fat", "g"],
        [v.saturated, 5, "saturated fat", "g"],
        [v.sodium, 600, "sodium", "mg"],
      ].filter(([value, line]) => value !== null && value > line);
      const share = v.kcal && v.protein ? Math.round(((v.protein * 4) / v.kcal) * 100) : null;
      return {
        ok: true,
        answer: `${high.length ? `High in ${high.map(([value, , name, unit]) => `${name} (${value} ${unit})`).join(", ")} per 100 g.` : "None of the values given is in the high range per 100 g."}${v.sugar !== null ? ` Sugar is ${round(v.sugar / 4)} teaspoons.` : ""}${share !== null ? ` ${share}% of the energy is protein.` : ""}`,
        values: v,
        high: high.map(([, , name]) => name),
        note: "Read as per 100 g. Look at the serving size: a packet is often two or three servings.",
      };
    },
  },
  {
    id: "habits",
    was: ["hlt-habit-tracker"],
    gate: /habit (?:tracker|grid|table)|track my habits|aadat|आदत/,
    run(input, text, raw) {
      const names = afterColon(input, raw)
        .split(/\n|,|;/)
        .map((one) => one.trim())
        .filter(Boolean)
        .slice(0, 10);
      if (!names.length)
        return need(
          "text",
          "Which habits? For example: habit tracker: walk 20 minutes, read, no sugar.",
        );
      return {
        ok: true,
        answer: `A week's grid for ${names.length} ${names.length === 1 ? "habit" : "habits"}${names.length > 3 ? ": start with the two that matter most" : ""}.`,
        text: table(
          ["Habit", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun", "Done"],
          names.map((one) => [one, "", "", "", "", "", "", "", ""]),
        ),
        hint: "Tie each one to something you do anyway (after tea, after brushing). One missed day is nothing; never miss two. The Habit coach plugin can keep it for you.",
      };
    },
  },
  {
    id: "symptoms",
    was: ["hlt-symptom-log"],
    gate: /symptom (?:log|diary)|symptoms? (?:for|to tell) (?:the |my )?doctor|bimari ka log|लक्षण/,
    run(input, text, raw) {
      const said = afterColon(input, raw)
        .split(/\n|;/)
        .map((one) => one.trim())
        .filter(Boolean);
      return {
        ok: true,
        answer: `A log for the doctor${said.length ? ` with your ${said.length} ${said.length === 1 ? "entry" : "entries"}` : ""}: day and time, what, how strong (0 to 10), how long, what came before, what helped.`,
        text: table(
          [
            "Day, time",
            "What",
            "0 to 10",
            "How long",
            "Before (food, sleep, stress, medicine)",
            "What helped",
          ],
          said.length
            ? said.map((one) => ["", one, "", "", "", ""])
            : Array(5).fill(["", "", "", "", "", ""]),
        ),
        private: true,
        note: "Go at once (112 or 108) with chest pain, trouble breathing, weakness on one side, a stiff neck with fever, fainting, or blood.",
      };
    },
  },
  {
    id: "vaccines",
    was: ["hlt-vaccine-record"],
    gate: /vaccin|teeka|tika(?:karan)?|टीका/,
    run(_input, text) {
      if (/child|baby|born|bachch|newborn|infant|बच्च|शिशु/.test(text))
        return {
          ok: true,
          answer:
            "A child's dates come from the national schedule: the first ones at birth, then at 6, 10 and 14 weeks, 9 to 12 months, 16 to 24 months, 5 to 6, 10 and 16 years. The health worker or the U-WIN app (uwin.mohfw.gov.in) shows which are due for your child; keep the card, here is a table for your own record.",
          text: table(
            ["Age", "Date due", "Given on", "Where"],
            [
              "At birth",
              "6 weeks",
              "10 weeks",
              "14 weeks",
              "9 to 12 months",
              "16 to 24 months",
              "5 to 6 years",
              "10 years",
              "16 years",
            ].map((age) => [age, "", "", ""]),
          ),
          private: true,
          note: "The health centre decides what is given; a dose that was missed can mostly be made up.",
        };
      return {
        ok: true,
        answer: "A record to fill in, with what adults in India are usually asked about.",
        text: table(
          ["Vaccine", "Date", "Batch", "Where", "Next"],
          [
            ["Tetanus, diphtheria (Td)", "", "", "", "every 10 years"],
            ["Hepatitis B", "", "", "", "three doses once"],
            ["Influenza", "", "", "", "every year"],
            ["Pneumococcus", "", "", "", "from 60, or with a long illness"],
            ["Typhoid", "", "", "", "ask the doctor"],
            ["COVID-19", "", "", "", "as advised"],
          ],
        ),
        private: true,
        note: "The card and a doctor decide what is due. For children the national schedule (U-WIN) counts.",
      };
    },
  },
  {
    id: "first-aid",
    was: ["hlt-first-aid-kit"],
    gate: /first[- ]?aid|फर्स्ट एड|प्राथमिक/,
    run(input, text) {
      const car = /car|bike|travel|gaadi|trip/.test(text);
      const list = [
        "sterile gauze, 5 x 5 and 10 x 10 cm (10 each)",
        "roller bandages, 5 and 10 cm (2 each)",
        "adhesive tape and plasters",
        "crepe bandage",
        "triangular bandage",
        "antiseptic solution and cotton",
        "burn gel or clean cling film",
        "disposable gloves (2 pairs) and a mask",
        "scissors, tweezers, safety pins",
        "digital thermometer",
        "ORS sachets (5)",
        "paracetamol 500 mg, an antihistamine, the family's own medicine",
        "torch",
        "card with 112, 108, the doctor, blood groups and allergies",
        ...(car ? ["reflective vest and triangle", "emergency blanket"] : []),
      ];
      return {
        ok: true,
        answer: `${list.length} things${car ? " for the car or a trip" : ""}: ${list.join("; ")}. Look at the dates every six months; keep it dry and away from children.`,
        list,
        note: "Burn: cool running water for 20 minutes, no ice, no toothpaste. Bleeding: press hard for 10 minutes without looking. Then the doctor.",
      };
    },
  },
];

export const run = skillOf(
  PARTS,
  "Tell me what to plan: sleep, water, breaks, stretching, a training week, a food label, a symptom log or a first aid box.",
);
export default run;
