// FRIDAY · tools/productivity/task-planner · lib/plan
//
// The day plan, a pure function: free time is the working day minus the events, and the open tasks go into it in a
// fixed order (overdue, due that day, due soon, no date, later; then priority; then the earlier deadline). A task that
// does not fit is named with the reason, never dropped.
const { MIN, clock, dayStart } = require("./when.cjs");

const RANK = { high: 0, normal: 1, low: 2 };
const STAGES = ["overdue", "due today", "due in 3 days", "due this week", "no date", "later"];

function stageOf(task, dayFrom, now) {
  if (task.dueAt == null) return 4;
  if (task.dueAt < now || task.dueAt < dayFrom) return 0;
  if (task.dueAt < dayStart(dayFrom, 1)) return 1;
  if (task.dueAt < dayStart(dayFrom, 4)) return 2;
  if (task.dueAt < dayStart(dayFrom, 8)) return 3;
  return 5;
}

/** Free gaps of [from, to) once the busy times are taken out. */
function gaps(from, to, busy) {
  const out = [];
  let at = from;
  for (const b of [...busy].sort((x, y) => x.start - y.start)) {
    if (b.end <= at) continue;
    if (b.start >= to) break;
    if (b.start > at) out.push({ start: at, end: Math.min(b.start, to) });
    at = Math.max(at, b.end);
  }
  if (at < to) out.push({ start: at, end: to });
  return out;
}

/**
 * `{ tasks, events:[{title,start,end}], dayFrom, start, end, now, breakMin, defaultMin }` (epoch ms) ->
 * `{ blocks:[{start,end,title,taskId?,event?,why,late?}], unplaced:[{id,title,why}], freeMin }`.
 */
function planDay({ tasks, events, dayFrom, start, end, now, breakMin = 10, defaultMin = 30 }) {
  const from = Math.max(start, Math.ceil(now / (5 * MIN)) * 5 * MIN);
  const free = gaps(from, end, events);
  const order = tasks
    .filter((task) => !task.done)
    .map((task) => ({ task, stage: stageOf(task, dayFrom, now) }))
    .sort(
      (a, b) =>
        a.stage - b.stage ||
        (RANK[a.task.priority] ?? 1) - (RANK[b.task.priority] ?? 1) ||
        (a.task.dueAt ?? Infinity) - (b.task.dueAt ?? Infinity) ||
        a.task.createdAt - b.task.createdAt ||
        String(a.task.id).localeCompare(String(b.task.id)),
    );
  const blocks = events
    .filter((e) => e.end > start && e.start < end)
    .map((e) => ({ start: e.start, end: e.end, title: e.title, event: true, why: "event" }));
  const unplaced = [];
  for (const { task, stage } of order) {
    const need = Math.max(5, Number(task.estimateMin) || defaultMin) * MIN;
    const slot = free.find((g) => g.end - g.start >= need);
    if (!slot) {
      const most = free.reduce((m, g) => Math.max(m, g.end - g.start), 0);
      unplaced.push({
        id: task.id,
        title: task.title,
        why:
          most < 5 * MIN
            ? "no free time left"
            : `needs ${need / MIN} min in one piece, the longest gap left is ${Math.floor(most / MIN)} min`,
      });
      continue;
    }
    const done = slot.start + need;
    blocks.push({
      start: slot.start,
      end: done,
      title: task.title,
      taskId: task.id,
      why: `${STAGES[stage]}${task.priority === "high" ? ", high priority" : ""}`,
      ...(stage === 1 && task.dueAt < done ? { late: true } : {}),
    });
    slot.start = Math.min(slot.end, done + breakMin * MIN);
  }
  blocks.sort((a, b) => a.start - b.start || a.end - b.end);
  return {
    blocks: blocks.map((b) => ({ ...b, from: clock(b.start), to: clock(b.end) })),
    unplaced,
    freeMin: Math.floor(free.reduce((sum, g) => sum + (g.end - g.start), 0) / MIN),
  };
}

module.exports = { planDay, gaps, stageOf, STAGES };
