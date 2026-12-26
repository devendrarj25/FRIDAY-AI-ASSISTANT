"use strict";
// Creator Studio: the page of the Creator Desk, which keeps the videos, with FRIDAY's own video tools for the files.

const DESK = "plugins/installed/creator-desk";
const KIT = "tools/media/creator-kit";
const ask = (as, tool, args = {}, optional = false) => ({ as, tool, args, optional });
const asks = (...calls) => ({ ok: true, calls });
const STAGES = ["idea", "script", "record", "edit", "ready"];
const dayOf = (at) =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
const many = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

function overview(tools, { given }) {
  if (!given) return asks(ask("list", `${DESK}#upload_calendar`));
  const today = dayOf(tools.now ? tools.now() : new Date());
  const videos = (given.list.videos || [])
    .map((one) => {
      const days = one.day
        ? Math.round((Date.parse(one.day) - Date.parse(today)) / 86400000)
        : null;
      const left = STAGES.length - 1 - STAGES.indexOf(one.stage);
      const state =
        days === null
          ? "no day yet"
          : days < 0
            ? `${many(-days, "day")} late`
            : left > 0 && days <= left
              ? `${many(left, "stage")} left, ${many(days, "day")} to go`
              : days === 0
                ? "goes out today"
                : "on time";
      return { ...one, state, late: days !== null && days < 0 };
    })
    .sort((a, b) => String(a.day || "9").localeCompare(String(b.day || "9")));
  const late = videos.filter((one) => one.late);
  const tight = videos.filter((one) => / left, /.test(one.state));
  const next = videos.find((one) => one.day && !one.late);
  return {
    ok: true,
    answer: videos.length
      ? [
          `${many(videos.length, "video")} in work.`,
          late.length ? `Late: ${late.map((one) => one.title).join(", ")}.` : "",
          tight.length
            ? `Tight: ${tight.map((one) => `${one.title} (${one.state})`).join(", ")}.`
            : "",
          next ? `Next out: ${next.title} on ${next.day}, now at ${next.stage}.` : "",
        ]
          .filter(Boolean)
          .join(" ")
      : "No video in work. Add an idea.",
    inWork: videos.length,
    late: late.length,
    ready: videos.filter((one) => one.stage === "ready").length,
    week: given.list.publishedThisWeek ?? 0,
    videos,
    stages: STAGES.map((stage) => ({
      stage,
      videos: videos.filter((one) => one.stage === stage).length,
    })).filter((one) => one.videos),
  };
}

function ready(_tools, { path, title, chapters, target = "youtube", given }) {
  if (!path && !title && !chapters)
    return { ok: false, error: "Give the video file, its title or its chapters." };
  if (!given)
    return asks(
      ...(path
        ? [ask("file", `${KIT}#upload_check`, { path, target }, Boolean(title || chapters))]
        : []),
      ...(title ? [ask("title", `${DESK}#check_title`, { title }, true)] : []),
      ...(chapters ? [ask("chapters", `${KIT}#chapters`, { text: chapters }, true)] : []),
    );
  const checks = [];
  const add = (part, answer, good) =>
    checks.push(
      answer.ok
        ? { part, state: good(answer) ? "good" : "to fix", note: answer.answer || "" }
        : { part, state: "not checked", note: answer.error },
    );
  if (given.file) add("File", given.file, (one) => one.ready === true);
  if (given.title) add("Title", given.title, (one) => one.score >= 70);
  if (given.chapters) add("Chapters", given.chapters, (one) => one.valid === true);
  const bad = checks.filter((one) => one.state === "to fix");
  const missed = checks.filter((one) => one.state === "not checked");
  return {
    ok: true,
    answer: [
      bad.length
        ? `Fix first: ${bad.map((one) => one.part.toLowerCase()).join(" and ")}.`
        : missed.length === checks.length
          ? "Nothing could be checked."
          : "What was checked is good.",
      missed.length
        ? `Not checked: ${missed.map((one) => `${one.part.toLowerCase()} (${one.note})`).join(", ")}.`
        : "",
    ]
      .filter(Boolean)
      .join(" "),
    checks,
  };
}

function chapters(_tools, { path, count, given }) {
  if (!given)
    return asks(
      ask("done", `${KIT}#chapters`, {
        ...(/\.(?:srt|vtt)$/i.test(path) ? { srt: path } : { path }),
        count,
      }),
    );
  return {
    ok: true,
    answer:
      given.done.valid === false
        ? `Not ready yet: ${(given.done.problems || []).join("; ")}`
        : "Copy them into the description.",
    text: given.done.text || "",
  };
}

const through = (tool, usual) =>
  function pass(_tools, { given, ...args }) {
    if (!given) return asks(ask("done", tool, args));
    const { done } = given;
    if (done.changed === false) return { ok: false, error: done.answer };
    return {
      ok: true,
      answer: done.answer || `${usual} ${done.file || done.out || done.folder || ""}`.trim(),
    };
  };

function selfTest() {
  const seen = overview(
    { now: () => new Date(2027, 0, 8) },
    {
      given: {
        list: {
          videos: [
            { title: "A", stage: "script", day: "2027-01-10" },
            { title: "B", stage: "edit", day: "2027-01-01" },
            { title: "C", stage: "ready", day: "" },
          ],
        },
      },
    },
  );
  if (seen.late !== 1 || seen.ready !== 1 || seen.videos[1].state !== "3 stages left, 2 days to go")
    throw new Error(`the calendar is wrong: ${JSON.stringify(seen.videos)}`);
  const checked = ready(null, {
    title: "x",
    given: {
      title: { ok: true, score: 40, answer: "short" },
      file: { ok: false, error: "no ffmpeg" },
    },
  });
  if (!checked.answer.startsWith("Fix first: title") || checked.checks[0].state !== "not checked")
    throw new Error("the check is wrong");
  return { ok: true };
}

module.exports = {
  overview,
  add: through(`${DESK}#add_video`),
  move: through(`${DESK}#move_on`),
  drop: through(`${DESK}#drop_video`),
  ready,
  captions: through("tools/media/av-studio#subtitles", "The captions are in"),
  clip: through(`${KIT}#vertical_clip`, "The clip is"),
  thumbnails: through(`${KIT}#best_frames`, "The pictures are in"),
  chapters,
  selfTest,
};
