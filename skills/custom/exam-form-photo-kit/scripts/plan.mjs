// The exact crop, pixels and JPEG setting for a form's photo or signature, and the check of the finished file.
import { given, number, plain, say, stop } from "./words.mjs";
import sizes from "../references/sizes.json" with { type: "json" };

const input = given();
const text = plain(input.prompt).replace(/(\d)\s*[x×*]\s*(\d)/g, "$1x$2");
const exam =
  sizes.exams.find((row) => row.id === input.exam) ||
  sizes.exams.find((row) => new RegExp(row.say).test(text));
const what =
  input.what ||
  (/sign|hastakshar|सिग्नेचर|हस्ताक्षर/.test(text) && !/photo|फोटो/.test(text) ? "signature" : "photo");

const range = /(\d+)\s*(?:kb)?\s*(?:-|–|to|se|and|aur|से)\s*(\d+)\s*(kb|केबी|mb)/.exec(text);
const under = /(\d+(?:\.\d+)?)\s*(kb|केबी|mb)/.exec(text);
const kb = (value, unit) => Number(value) * (unit === "mb" ? 1024 : 1);
const pairs = [...text.matchAll(/(\d{2,5})x(\d{2,5})/g)].map((hit) => [
  Number(hit[1]),
  Number(hit[2]),
]);
// A camera picture is far larger than any form asks for: such a pair is the picture he has.
const mine =
  pairs.find(([w, h]) => w > 1100 || h > 1100) ??
  (exam &&
  pairs.length === 1 &&
  pairs[0][0] * pairs[0][1] > 2 * exam[what].width * exam[what].height
    ? pairs[0]
    : null);
const cm = /(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)\s*cm/.exec(text);
const known = exam?.[what] ?? {};
const maxKB =
  number(input.maxKB) ??
  (range ? kb(range[2], range[3]) : under ? kb(under[1], under[2]) : (known.maxKB ?? null));
const minKB = number(input.minKB) ?? (range ? kb(range[1], range[3]) : (known.minKB ?? 0));
const dpi = number(input.dpi) ?? (number(/(\d{2,3})\s*dpi/.exec(text)?.[1]) || 200);
const size = cm
  ? [Math.round((Number(cm[1]) / 2.54) * dpi), Math.round((Number(cm[2]) / 2.54) * dpi)]
  : (pairs.find((pair) => pair !== mine) ?? null);
const width = number(input.width) ?? size?.[0] ?? known.width ?? null;
const height = number(input.height) ?? size?.[1] ?? known.height ?? null;
if (maxKB === null)
  stop(
    `I need the size the form asks for in KB (for example: photo 20 to 50 KB, 200 x 230 pixels), or the name of the exam: ${sizes.exams.map((row) => row.name).join(", ")}.`,
  );
if (minKB > maxKB)
  stop("The smallest size is larger than the largest one. Please check the numbers.");

const source = [
  number(input.sourceWidth) ?? mine?.[0] ?? null,
  number(input.sourceHeight) ?? mine?.[1] ?? null,
];
let crop = null;
if (source[0] && source[1] && width && height) {
  const want = width / height;
  const have = source[0] / source[1];
  const cut =
    have > want
      ? [Math.round(source[1] * want), source[1]]
      : [source[0], Math.round(source[0] / want)];
  // A face sits in the upper part of a portrait: what is cut comes off the bottom first.
  crop = {
    width: cut[0],
    height: cut[1],
    left: Math.round((source[0] - cut[0]) / 2),
    top:
      what === "photo"
        ? Math.round((source[1] - cut[1]) / 4)
        : Math.round((source[1] - cut[1]) / 2),
  };
}
const enlarged = source[0] && width && (crop ? crop.width : source[0]) < width;
const bytes = number(input.finalBytes);
const finalPixels = [number(input.finalWidth), number(input.finalHeight)];
const checks = [];
if (bytes !== null) {
  const got = bytes / 1024;
  checks.push({
    what: "file size",
    ok: got <= maxKB && got >= minKB,
    is: `${got.toFixed(1)} KB`,
    must: `${minKB ? `${minKB} to ` : "up to "}${maxKB} KB`,
    ...(got > maxKB
      ? {
          do: "lower the JPEG quality by 10 and save again; go below 60 only after making it smaller",
        }
      : got < minKB
        ? { do: "raise the quality to 95, then make the picture larger, never add empty bytes" }
        : {}),
  });
}
if (finalPixels[0] && width)
  checks.push({
    what: "pixels",
    ok: finalPixels[0] === width && finalPixels[1] === height,
    is: finalPixels.join(" x "),
    must: `${width} x ${height}`,
  });
const bad = checks.filter((row) => !row.ok);
// Half a byte to a byte per pixel is where a JPEG portrait looks clean.
const perPixel = width && height ? (((minKB + maxKB) / 2) * 1024 * 8) / (width * height) : null;
const quality = perPixel === null ? 85 : Math.max(50, Math.min(95, Math.round(45 + perPixel * 14)));
say({
  answer: checks.length
    ? bad.length
      ? `Not ready: ${bad.map((row) => `${row.what} is ${row.is}, must be ${row.must}${row.do ? `; ${row.do}` : ""}`).join(". ")}.`
      : `Ready: ${checks.map((row) => `${row.what} ${row.is}`).join(", ")}.`
    : `${exam ? `${exam.name} ${what}: ` : `${what[0].toUpperCase()}${what.slice(1)}: `}JPEG, ${width ? `${width} x ${height} pixels, ` : ""}${minKB ? `${minKB} to ${maxKB} KB` : `up to ${maxKB} KB`}. ${crop ? `Crop ${crop.width} x ${crop.height} from left ${crop.left}, top ${crop.top}, then resize.` : "Tell me the size of your picture and I give the exact crop."}`,
  target: { width, height, minKB, maxKB, format: "JPEG", dpi },
  ...(crop ? { crop } : {}),
  startQuality: quality,
  ...(checks.length ? { checks, ready: !bad.length } : {}),
  ...(enlarged
    ? {
        warning:
          "Your picture is smaller than the target: it will look soft. Take a new one if you can.",
      }
    : {}),
  ...(exam
    ? {
        exam: exam.id,
        ...(exam.note ? { note: exam.note } : {}),
        ...(exam.extra ? { extra: exam.extra } : {}),
        source: exam.source,
        checkedAt: sizes.checkedAt,
        compare: "Compare with this year's notice: it decides.",
      }
    : {}),
});
