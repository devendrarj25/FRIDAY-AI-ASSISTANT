// FRIDAY · skill: fin-invest-tax
// Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
// CAGR and ROI, break-even, inflation and India income tax. Money questions about returns, costs and tax.
// It holds 4 small tools (parts). A request that names one runs it; otherwise every tool whose topic matches the
// request runs, the first answer is the main result and the others are listed under "also". Pass part to pick one.

/** Numbers and units said in Hindi or Hinglish, in the words the tools below read. */
const units = (text) =>
  text
    .replace(/[०-९]/g, (digit) => String("०१२३४५६७८९".indexOf(digit)))
    .replace(/(\d)\s*(?:लाख)/g, "$1 lakh")
    .replace(/(\d)\s*(?:करोड़|करोड़)/g, "$1 crore")
    .replace(/(\d)\s*(?:हज़ार|हज़ार|हजार|hazaa?r|hajaa?r)(?![a-z])/gi, "$1 thousand")
    .replace(/(\d)\s*(?:प्रतिशत|फ़ीसदी|फीसदी|pratishat|feesadi)/gi, "$1%")
    .replace(/(\d)\s*(?:सालों|साल|वर्षों|वर्ष|saal|varsh)(?![a-z])/gi, "$1 years")
    .replace(/(\d)\s*(?:महीनों|महीने|महीना|माह|mahine|mahina|maheene)(?![a-z])/gi, "$1 months")
    .replace(/(\d)\s*(?:दिनों|दिन|din)(?![a-z])/gi, "$1 days")
    .replace(/(\d)\s*(?:घंटे|घंटा|ghante|ghanta)(?![a-z])/gi, "$1 hours")
    .replace(/(\d)\s*(?:मिनट|minat)(?![a-z])/gi, "$1 minutes")
    .replace(/(\d)\s*(?:किलोमीटर|किमी)/g, "$1 km")
    .replace(/(\d)\s*(?:किलोग्राम|किलो|kilo)(?![a-z])/gi, "$1 kg")
    .replace(/(\d)\s*(?:सेंटीमीटर|सेमी)/g, "$1 cm");
const heard = (text) =>
  units(text)
    .replace(/आयकर|इनकम टैक्स|इन्कम टैक्स/g, "income tax")
    .replace(/टैक्स/g, "tax")
    .replace(/कितना/g, "kitna")
    .replace(/सैलरी|वेतन/g, "salary")
    .replace(/महंगाई|\bmehngai\b/gi, "inflation")
    .replace(/पुरानी (?:रिजीम|व्यवस्था)|purani regime/gi, "old regime");

const PARTS = [
  {
    id: "cagr-roi",
    lead: /\bcagr\b/,
    gate: /cagr|\broi\b|return on|growth rate|annuali[sz]ed|absolute return|invested/,
    run: (() => {
      // Returns: CAGR between two values, absolute return and ROI, and the future value of a target growth rate.
      const SCALE = {
        lakh: 1e5,
        lac: 1e5,
        crore: 1e7,
        cr: 1e7,
        k: 1e3,
        thousand: 1e3,
        m: 1e6,
        million: 1e6,
      };
      const amounts = (t) =>
        [
          ...t.matchAll(/(\d+(?:,\d+)*(?:\.\d+)?)\s*(lakh|lac|crore|cr|thousand|million|k)?\b/g),
        ].map((m) => ({
          v: Number(m[1].replace(/,/g, "")) * (m[2] ? SCALE[m[2]] : 1),
          idx: m.index,
          len: m[0].length,
        }));
      const r2 = (n) => Math.round(n * 100) / 100;

      async function run(input = {}) {
        let t = String(input?.prompt ?? input?.text ?? "")
          .toLowerCase()
          .replace(/₹|\brs\b\.?|\binr\b|\$/g, " ");
        let years = input.years != null ? Number(input.years) : NaN;
        const dm = /(\d+(?:\.\d+)?)\s*(years?|yrs?|yr|months?|mths?)\b/.exec(t);
        if (dm) {
          if (!Number.isFinite(years))
            years = /^m/.test(dm[2]) ? Number(dm[1]) / 12 : Number(dm[1]);
          t = t.replace(dm[0], " ");
        }
        let start = input.start != null ? Number(input.start) : NaN;
        let end = input.end != null ? Number(input.end) : NaN;
        if (!(start > 0) || !(end > 0)) {
          const a = amounts(t).filter((x) => x.v > 0);
          const from = /(?:from|invested?|bought|started with|put)\s+/.exec(t);
          if (a.length >= 2) {
            start = a[0].v;
            end = a[1].v;
          }
          void from;
        }
        if (!(start > 0) || !(end > 0))
          return {
            ok: false,
            error:
              "Give a start and an end value, e.g. CAGR from 1 lakh to 2.5 lakh in 5 years, or invested 50000 got 65000.",
          };
        const gain = end - start;
        const roi = (gain / start) * 100;
        const out = { ok: true, start, end, gain: r2(gain), absoluteReturnPercent: r2(roi) };
        if (years > 0) {
          out.years = r2(years);
          out.cagrPercent = r2((Math.pow(end / start, 1 / years) - 1) * 100);
          out.multiple = r2(end / start);
          out.answer = `${r2(start)} to ${r2(end)} in ${r2(years)} year(s): CAGR ${out.cagrPercent}% a year, total return ${out.absoluteReturnPercent}% (${out.multiple}x).`;
        } else {
          out.answer = `${r2(start)} to ${r2(end)}: gain ${r2(gain)}, ROI ${out.absoluteReturnPercent}%. Add the number of years to get the yearly rate (CAGR).`;
        }
        return out;
      }

      return run;
    })(),
  },
  {
    id: "break-even",
    lead: /break.?even/,
    gate: /break.?even/,
    run: (() => {
      // Break-even: units and revenue needed to cover fixed costs, and profit at a planned volume.
      async function run(input = {}) {
        const t = String(input?.prompt ?? input?.text ?? "")
          .toLowerCase()
          .replace(/₹|\brs\b\.?|\binr\b|,/g, " ");
        const get = (key, re) =>
          input[key] != null ? Number(input[key]) : Number((re.exec(t) ?? [])[1]);
        const fixed = get("fixed", /fixed(?:\s+costs?)?\s*(?:of|is|=|:)?\s*(\d+(?:\.\d+)?)/);
        const price = get(
          "price",
          /(?:selling\s+)?price(?:\s+per\s+unit)?\s*(?:of|is|=|:)?\s*(\d+(?:\.\d+)?)/,
        );
        const variable = get(
          "variable",
          /variable(?:\s+costs?)?(?:\s+per\s+unit)?\s*(?:of|is|=|:)?\s*(\d+(?:\.\d+)?)/,
        );
        const planned = get(
          "units",
          /(?:sell|selling|planned|units?)\s*(?:of|is|=|:)?\s*(\d+)\s*(?:units?)?/,
        );
        if (
          ![fixed, price, variable].every((x) => Number.isFinite(x) && x >= 0) ||
          price <= variable
        ) {
          return {
            ok: false,
            error:
              "Give fixed costs, price per unit and variable cost per unit (price must be higher), e.g. break even fixed 50000 price 200 variable 120.",
          };
        }
        const margin = price - variable;
        const units = Math.ceil(fixed / margin);
        const out = {
          ok: true,
          contributionPerUnit: margin,
          contributionMarginPercent: Math.round((margin / price) * 1000) / 10,
          breakEvenUnits: units,
          breakEvenRevenue: units * price,
        };
        let line = `Each unit contributes ${margin} (${out.contributionMarginPercent}%). Break even at ${units} units, revenue ${units * price}.`;
        if (Number.isFinite(planned) && planned > 0) {
          out.profitAtPlanned = planned * margin - fixed;
          out.marginOfSafetyPercent = Math.round(((planned - units) / planned) * 1000) / 10;
          line += ` At ${planned} units the profit is ${out.profitAtPlanned} (margin of safety ${out.marginOfSafetyPercent}%).`;
        }
        out.answer = line;
        return out;
      }

      return run;
    })(),
  },
  {
    id: "inflation-adjust",
    lead: /inflation|purchasing power/,
    gate: /inflation|purchasing power/,
    run: (() => {
      // Inflation: what an amount costs or is worth after some years at a given inflation rate.
      const SCALE = { lakh: 1e5, lac: 1e5, crore: 1e7, cr: 1e7, k: 1e3, thousand: 1e3 };
      const r2 = (n) => Math.round(n * 100) / 100;
      const inr = (n) =>
        r2(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

      async function run(input = {}) {
        let t = String(input?.prompt ?? input?.text ?? "")
          .toLowerCase()
          .replace(/₹|\brs\b\.?|\binr\b/g, " ");
        const rm = /(\d+(?:\.\d+)?)\s*(?:%|percent)/.exec(t);
        const rate = input.rate != null ? Number(input.rate) : rm ? Number(rm[1]) : NaN;
        if (rm) t = t.replace(rm[0], " ");
        const dm = /(\d+(?:\.\d+)?)\s*(years?|yrs?|yr)\b/.exec(t);
        const years = input.years != null ? Number(input.years) : dm ? Number(dm[1]) : NaN;
        if (dm) t = t.replace(dm[0], " ");
        const am = /(\d+(?:,\d+)*(?:\.\d+)?)\s*(lakh|lac|crore|cr|thousand|k)?\b/.exec(t);
        const amount =
          input.amount != null
            ? Number(input.amount)
            : am
              ? Number(am[1].replace(/,/g, "")) * (am[2] ? SCALE[am[2]] : 1)
              : NaN;
        if (![amount, rate, years].every((x) => Number.isFinite(x) && x > 0)) {
          return {
            ok: false,
            error:
              "Give an amount, an inflation rate and years, e.g. 1 lakh after 10 years at 6% inflation.",
          };
        }
        const future = amount * Math.pow(1 + rate / 100, years);
        const worth = amount / Math.pow(1 + rate / 100, years);
        return {
          ok: true,
          futureCostOfSameThing: r2(future),
          todaysWorthOfAmountThen: r2(worth),
          answer: `At ${rate}% inflation for ${years} year(s): something that costs ${inr(amount)} today will cost ${inr(future)}; and ${inr(amount)} then will buy only what ${inr(worth)} buys today.`,
        };
      }

      return run;
    })(),
  },
  {
    id: "income-tax-india",
    lead: /income tax|tax slab|(?:kitna|how much) tax|tax (?:kitna|on (?:my |a )?(?:salary|income|\d))|salary .*\btax\b/,
    gate: /income tax|\b80\s*(?:c|d|ccd)\b|tax on|tax for|tax slab|\bitr\b|new regime|old regime|tax payable|tax liability|take.?home|kitna tax|tax kitna/,
    run: (() => {
      // Income tax of a resident individual below 60, new and old regime, by the rules of the year that is asked for.
      // upTo in rupees (null is no limit), rates in percent. A year the table does not hold yet gets the newest rules, and
      // the answer says so.
      const CHECKED = "2026-12-26";
      const PORTAL =
        "https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1";
      const OLD = {
        slabs: [
          [250000, 0],
          [500000, 5],
          [1000000, 20],
          [null, 30],
        ],
        standard: 50000,
        rebateUpTo: 500000,
        topSurcharge: 37,
      };
      const NEW_2025 = {
        slabs: [
          [400000, 0],
          [800000, 5],
          [1200000, 10],
          [1600000, 15],
          [2000000, 20],
          [2400000, 25],
          [null, 30],
        ],
        standard: 75000,
        rebateUpTo: 1200000,
        topSurcharge: 25,
      };
      const YEARS = [
        {
          year: "2024-25",
          from: "2024-04-01",
          to: "2025-03-31",
          name: "FY 2024-25 (AY 2025-26)",
          source: PORTAL,
          new: {
            slabs: [
              [300000, 0],
              [700000, 5],
              [1000000, 10],
              [1200000, 15],
              [1500000, 20],
              [null, 30],
            ],
            standard: 75000,
            rebateUpTo: 700000,
            topSurcharge: 25,
          },
          old: OLD,
        },
        {
          year: "2025-26",
          from: "2025-04-01",
          to: "2026-03-31",
          name: "FY 2025-26 (AY 2026-27)",
          source: PORTAL,
          new: NEW_2025,
          old: OLD,
        },
        {
          year: "2026-27",
          from: "2026-04-01",
          to: "2027-03-31",
          name: "tax year 2026-27 (Income-tax Act 2025)",
          source:
            "https://www.businesstoday.in/personal-finance/tax/story/income-tax-slabs-fy-2026-27-will-rates-change-from-april-1-under-new-tax-rules-details-523303-2026-04-01",
          new: NEW_2025,
          old: OLD,
        },
      ];
      const SURCHARGE = [
        [5000000, 0],
        [10000000, 10],
        [20000000, 15],
        [50000000, 25],
        [null, 37],
      ];
      const SCALE = {
        lakhs: 1e5,
        lakh: 1e5,
        lacs: 1e5,
        lac: 1e5,
        lpa: 1e5,
        l: 1e5,
        crore: 1e7,
        cr: 1e7,
        k: 1e3,
        thousand: 1e3,
      };
      const AMOUNT = "(\\d+(?:\\.\\d+)?)\\s*(lakhs?|lacs?|lpa|crore|cr|thousand|k|l)?\\b";
      const money = (match) => (match ? Number(match[1]) * (SCALE[match[2]] ?? 1) : NaN);
      const inr = (n) => Math.round(n).toLocaleString("en-IN");

      function slabTax(income, slabs) {
        let tax = 0;
        let floor = 0;
        for (const [limit, rate] of slabs) {
          const top = limit ?? Infinity;
          if (income > floor) tax += ((Math.min(income, top) - floor) * rate) / 100;
          floor = top;
        }
        return tax;
      }
      function withSurcharge(taxable, set) {
        const own = slabTax(taxable, set.slabs);
        let floor = 0;
        let below = 0;
        for (const [limit, rate] of SURCHARGE) {
          const percent = Math.min(rate, set.topSurcharge);
          if (taxable <= (limit ?? Infinity)) {
            // Marginal relief: a rupee above the line never costs more than that rupee.
            return percent
              ? Math.min(
                  own * (1 + percent / 100),
                  slabTax(floor, set.slabs) * (1 + below / 100) + taxable - floor,
                )
              : own;
          }
          floor = limit;
          below = percent;
        }
        return own;
      }
      function taxOf(income, salaried, deductions, set, relief) {
        const taxable = Math.max(
          0,
          income - (salaried ? Math.min(income, set.standard) : 0) - deductions,
        );
        let tax = withSurcharge(taxable, set);
        if (taxable <= set.rebateUpTo) tax = 0;
        else if (relief) tax = Math.min(tax, taxable - set.rebateUpTo);
        return {
          taxableIncome: taxable,
          taxBeforeCess: Math.round(tax),
          totalWithCess: Math.round(tax * 1.04),
          monthly: Math.round((tax * 1.04) / 12),
        };
      }
      /** The old regime's slabs with the free part of an age: below 60, from 60, from 80. */
      const slabsFrom = (free) => [
        [free, 0],
        ...(free < 500000 ? [[500000, 5]] : []),
        [1000000, 20],
        [null, 30],
      ];
      // What one section takes off at most. 80D depends on who is insured, so it is taken as said.
      const HEADS = [
        [/80\s*ccd(?:\s*\(?1b\)?)?|\bnps\b/, 50000],
        [/80\s*c\b|\bppf\b|\belss\b|investments?/, 150000],
        [/80\s*d\b|health insurance|mediclaim/, null],
        [/home loan interest|\b24\s*\(?b\)?/, 200000],
        [/\bhra\b|deductions?/, null],
      ];
      /** "1.5 lakh 80C and 25000 80D" or "80C 1.5 lakh, 80D 25000": each sum goes to the head it stands next to. */
      function deductionsIn(text) {
        let rest = text;
        let sum = 0;
        // "12 lakh 80C 1.5 lakh" says the head first, "12 lakh, 1.5 lakh in 80C" the sum first: what stands last tells which.
        const heads = [
          ...text.matchAll(new RegExp(HEADS.map(([head]) => head.source).join("|"), "g")),
        ];
        const sums = [
          ...text
            .replace(/80\s*(?:ccd|c|d)/g, (all) => "x".repeat(all.length))
            .matchAll(/\d+(?:\.\d+)?/g),
        ];
        const headFirst = (sums.at(-1)?.index ?? 0) > (heads.at(-1)?.index ?? 0);
        for (const [head, most] of HEADS) {
          const name = `(?:${head.source})`;
          const before = new RegExp(
            `(?<![\\w.])${AMOUNT}\\s*(?:(?:in|of|under|as|for|ka|ke|ki|me|mein)\\s+)?${name}`,
          ).exec(rest);
          const after = new RegExp(
            `${name}(?!\\s*(?:and|aur|on|with|pe|par|salary|income)\\b)[^\\d,;]{0,14}${AMOUNT}`,
          ).exec(rest);
          const found =
            before && (!after || (!headFirst && before.index <= after.index)) ? before : after;
          if (!found) continue;
          const value = money([found[0], ...found.slice(1).filter((_, at) => at < 2)]);
          sum += most ? Math.min(most, value) : value;
          rest = rest.replace(found[0], " ");
        }
        return { sum, rest };
      }
      /** The age that is said, cut out so that it is never read as the income. */
      function ageIn(text) {
        const found =
          /\b(?:age[d]?|umar|umra)\s*(?:is|=|:)?\s*(\d{2,3})\b(?:\s*years?)?/.exec(text) ??
          /\b(\d{2,3})\s*(?:years? old|yrs? old|years? ki (?:umar|age))\b/.exec(text) ??
          /\b(?:super\s+)?senior(?:\s+citizen)?\s*(?:of|aged)?\s*(\d{2,3})\b(?!\s*(?:lakh|lac|crore|cr|k|thousand)|[\d,.])/.exec(
            text,
          );
        if (found) return { age: Number(found[1]), rest: text.replace(found[0], " ") };
        if (/super senior/.test(text)) return { age: 80, rest: text };
        return { age: /senior citizen|\bsenior\b/.test(text) ? 60 : undefined, rest: text };
      }
      const label = (start) => `${start}-${String((start + 1) % 100).padStart(2, "0")}`;

      async function run(input = {}) {
        const text = String(input?.prompt ?? input?.text ?? "")
          .toLowerCase()
          .replace(/₹|\brs\b\.?|\binr\b/g, " ")
          .replace(/(\d),(?=\d)/g, "$1");
        const named = /\b(ay|assessment year)?\s*(20\d\d)\s*[-–/]\s*(?:20)?(\d\d)(?![\d-])/.exec(
          // "FY 25-26" is the year 2025-26.
          String(input.year ?? text).replace(
            /\b(fy|ay|tax year|financial year|assessment year)\s*'?(\d\d)\s*[-–/]\s*(\d\d)(?!\d)/g,
            "$1 20$2-$3",
          ),
        );
        const now = new Date();
        const today = /^(\d{4})-(\d{2})/.exec(String(input.today ?? "")) ?? [
          null,
          now.getFullYear(),
          now.getMonth() + 1,
        ];
        const wanted = named
          ? label(Number(named[2]) - (named[1] ? 1 : 0))
          : label(Number(today[1]) - (Number(today[2]) < 4 ? 1 : 0));
        const rules =
          YEARS.find((one) => one.year === wanted) ??
          (wanted > YEARS.at(-1).year ? YEARS.at(-1) : null);
        if (!rules)
          return {
            ok: false,
            error: `I hold the rules from ${YEARS[0].name} on, not of ${wanted}.`,
          };

        const plain = text.replace(
          /\b(?:fy|ay|tax year|financial year|assessment year)?\s*(?:20\d\d|'?\d\d(?=\s*[-–/]\s*\d\d(?!\d)))(?:\s*[-–/]\s*\d{2,4})?/g,
          " ",
        );
        const { sum: said, rest: unaged } = deductionsIn(plain);
        const { age, rest } = ageIn(unaged);
        let income =
          input.income != null
            ? Number(input.income)
            : money(new RegExp(`(?<![\\w.])${AMOUNT}`).exec(rest));
        if (
          input.income == null &&
          /(?:a|per|every) month|monthly|mahine|\bmahina\b|महीन/.test(rest)
        )
          income *= 12;
        if (!(income > 0))
          return {
            ok: false,
            needsInput: ["income"],
            error: "What is the income of the year? For example: income tax on 15 lakh salary.",
          };
        const salaried =
          input.salaried ??
          !/business|freelanc|self.?employed|professional|rent|interest/.test(text);
        const deductions = Number(input.deductions) || said || 0;
        const newRegime = taxOf(income, salaried, 0, rules.new, true);
        // Only the old regime gives an older person a higher free part.
        const years = Number(input.age ?? age);
        const free = years >= 80 ? 500000 : years >= 60 ? 300000 : 250000;
        const oldRegime = {
          ...taxOf(income, salaried, deductions, { ...rules.old, slabs: slabsFrom(free) }, false),
          deductionsUsed: deductions,
        };
        const better = newRegime.totalWithCess <= oldRegime.totalWithCess ? "new" : "old";
        const showOld =
          /old regime|compare|which|better|deduction|80c|80d|\bnps\b|\bhra\b/.test(text) ||
          input.compare ||
          deductions > 0;
        const oldOnly = /old regime/.test(text) && !/new|compare|which|better/.test(text);
        const who = years >= 80 ? "80 or older" : years >= 60 ? "60 to 79" : "Below 60";
        const newLine = `New regime, ${rules.name}${salaried ? `, standard deduction ${inr(rules.new.standard)}` : ""}: taxable ${inr(newRegime.taxableIncome)}, tax with 4% cess ${inr(newRegime.totalWithCess)} (about ${inr(newRegime.monthly)} a month).`;
        const oldLine = `Old regime${oldOnly ? `, ${rules.name}` : ""}${salaried ? `, standard deduction ${inr(rules.old.standard)}` : ""} and ${inr(deductions)} of other deductions: taxable ${inr(oldRegime.taxableIncome)}, tax with cess ${inr(oldRegime.totalWithCess)}.`;
        const verdict =
          newRegime.totalWithCess === oldRegime.totalWithCess
            ? "Both regimes come to the same."
            : `The ${better} regime is lower by ${inr(Math.abs(newRegime.totalWithCess - oldRegime.totalWithCess))}.`;
        return {
          ok: true,
          financialYear: rules.year,
          year: rules.name,
          income,
          newRegime,
          oldRegime,
          lowerTaxRegime: better,
          source: rules.source,
          checkedAt: CHECKED,
          answer:
            `${rules.year === wanted ? "" : `I hold no rules for ${wanted} yet, so this is by ${rules.name}. `}` +
            (showOld
              ? `${oldOnly ? `${oldLine} ${newLine}` : `${newLine} ${oldLine}`} ${verdict}`
              : `${newLine} Say 'compare old regime with 80C 1.5 lakh' to see the old regime.`) +
            ` ${who}, resident; capital gains and other special incomes are not in it. Rates checked on ${CHECKED}; confirm at incometax.gov.in.`,
        };
      }

      return run;
    })(),
  },
  {
    id: "mkt-compound-growth",
    only: true,
    lead: /compound(?:ing|ed)? (?:growth|table)|grow(?:s|th)? .*(?:year by year|every year)|year by year growth/,
    async run(input) {
      const said = String(input.prompt ?? "")
        .toLowerCase()
        .replace(/(\d),(?=\d)/g, "$1");
      const SCALE = { lakh: 1e5, lac: 1e5, crore: 1e7, cr: 1e7, k: 1e3, thousand: 1e3 };
      const rate = Number(input.ratePct ?? /(\d+(?:\.\d+)?)\s*(?:%|percent)/.exec(said)?.[1]);
      const years = Number(input.years ?? /(\d+)\s*(?:years?|saal|yrs?|साल)/.exec(said)?.[1]);
      const sum =
        /(\d+(?:\.\d+)?)\s*(lakh|lac|crore|cr|thousand|k)?\b(?!\s*(?:%|percent|years?|saal|yrs?|\.))/.exec(
          said,
        );
      const principal = Number(
        input.principal ?? (sum ? Number(sum[1]) * (SCALE[sum[2]] ?? 1) : NaN),
      );
      const missing = [
        ["principal", principal > 0],
        ["ratePct", Number.isFinite(rate)],
        ["years", years >= 1],
      ]
        .filter(([, there]) => !there)
        .map(([name]) => name);
      if (missing.length)
        return {
          ok: false,
          needsInput: missing,
          error:
            "I need the amount, the yearly rate and the years, like 1 lakh at 8% for 5 years, year by year growth.",
        };
      const times = Math.max(
        1,
        Math.round(
          Number(
            input.compoundsPerYear ?? (/quarter/.test(said) ? 4 : /month/.test(said) ? 12 : 1),
          ),
        ),
      );
      const table = Array.from({ length: Math.min(60, Math.round(years)) }, (_, at) => ({
        year: at + 1,
        amount: Math.round(principal * (1 + rate / 100 / times) ** (times * (at + 1)) * 100) / 100,
      }));
      const inr = (value) => Math.round(value).toLocaleString("en-IN");
      return {
        ok: true,
        answer: `${inr(principal)} at ${rate}% becomes ${inr(table.at(-1).amount)} in ${table.length} year${table.length > 1 ? "s" : ""}: ${table.map((row) => `year ${row.year} ${inr(row.amount)}`).join(", ")}. A fixed rate is a calculation, no promise of any investment.`,
        final: table.at(-1).amount,
        compoundsPerYear: times,
        table,
      };
    },
  },
  {
    id: "mkt-cagr",
    only: true,
    run: (input) =>
      partOf("cagr-roi").run({
        ...input,
        start: input.startValue ?? input.start,
        end: input.endValue ?? input.end,
      }),
  },
];

const partOf = (id) => PARTS.find((part) => part.id === id);

/** How the same things are said in Hindi and Hinglish, in the words the tools below read. */
const SPOKEN = [
  [/सीएजीआर/gi, "cagr"],
  [
    /(\d[\d.,]*(?: ?(?:lakh|crore|thousand))?)\s+(?:से|se)\s+(\d[\d.,]*(?: ?(?:lakh|crore|thousand))?)/gi,
    "$1 to $2",
  ],
];
/** Only the request itself: nothing that is pasted under it or behind a colon is changed. */
function inOneTongue(text) {
  const at = text.search(/\n|：|(?<!https?|\b[a-z]):(?!\d\d(?!\d))/i);
  const ask = (at < 0 ? text : text.slice(0, at)).normalize("NFC");
  const known = SPOKEN.reduce((line, [from, to]) => line.replace(from, to), ask);
  return at < 0 ? known : known + text.slice(at);
}

/** What to ask for when the tool that was meant lacks something. */
const NEEDS = {
  "cagr-roi": ["years"],
  "inflation-adjust": ["years"],
};
/** "What is a cron schedule" asks what it is, not for one to be read. */
const ASKS_ABOUT =
  /^\s*(?:what (?:is|are)|what's|how do(?:es)?|why)\b(?!.*\b(?:my|mine|this|these)\b)|(?:kya|क्या) (?:hai|hota|hoti|होता|होती)\s*\??\s*$/;

/** What to say when no tool could answer: the one that named a real fault speaks, else what this skill does and how to ask. */
const ABOUT =
  "CAGR and ROI, break-even, inflation and India income tax: that is what this skill does. Say it like: income tax on 15 lakh salary for tax year 2026-27.";
function whatFits(misses) {
  const said = [...new Set(misses.map((miss) => miss.result?.error).filter(Boolean))];
  const fault = said.find((line) => !/^(?:Give|Say|Need|Try|Paste|No )/.test(line));
  return fault ?? (said.length === 1 ? said[0] : ABOUT);
}

// `agent` names who asks; it is no value for a tool.
const PLAIN = new Set(["prompt", "text", "previous", "agent"]);

export async function run(input = {}) {
  const wanted = input?.part != null ? String(input.part) : "";
  const said = String(input?.prompt ?? "");
  // What is asked may be said in Hindi or Hinglish; `heard` puts it into the words the tools below read.
  if (said && !wanted) input = { ...input, prompt: heard(inOneTongue(said)) };
  const prompt = String(input?.prompt ?? input?.text ?? "").toLowerCase();
  const structured = Object.keys(input ?? {}).some((k) => !PLAIN.has(k));
  const chosen = wanted ? PARTS.filter((p) => p.id === wanted) : PARTS;
  if (wanted && !chosen.length) {
    return {
      ok: false,
      error: `Unknown part "${wanted}". Parts: ${PARTS.map((p) => p.id).join(", ")}.`,
    };
  }
  // The tool whose own words stand in the request leads, and when it lacks something it asks: no other one answers for it.
  const leads = wanted ? [] : PARTS.filter((p) => p.lead?.test(prompt));
  const named = leads.find((p) => p.only) ?? leads[0] ?? null;
  const order = named?.only
    ? [named]
    : named
      ? [named, ...chosen.filter((p) => p !== named)]
      : chosen;
  const hits = [];
  const misses = [];
  for (const p of order) {
    if (p !== named && !wanted && (p.only || (p.gate && !structured && !p.gate.test(prompt))))
      continue;
    let r;
    try {
      r = await p.run(input);
    } catch (error) {
      r = { ok: false, error: String(error?.message ?? error) };
    }
    if (r && r.ok === true) hits.push({ part: p.id, result: r });
    else misses.push({ part: p.id, result: r });
    if (p === named && !hits.length) {
      const lacks = ASKS_ABOUT.test(prompt) ? [] : (NEEDS[p.id] ?? []);
      const needsInput = r?.needsInput ?? (typeof lacks === "function" ? lacks(prompt) : lacks);
      return { ...(r ?? {}), ok: false, part: p.id, ...(needsInput.length ? { needsInput } : {}) };
    }
  }
  if (!hits.length) {
    if (wanted) return { ...(misses[0]?.result ?? { ok: false }), ok: false, part: wanted };
    return {
      ok: false,
      error: whatFits(misses),
      parts: PARTS.map((p) => p.id),
    };
  }
  const [first, ...rest] = hits;
  const out = { ...first.result, part: first.part };
  if (rest.length) out.also = rest.map((h) => ({ part: h.part, answer: h.result.answer ?? null }));
  return out;
}

export default run;
