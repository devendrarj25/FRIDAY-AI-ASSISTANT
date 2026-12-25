// FRIDAY · tools/productivity/task-planner · Tasks & Day Planner
//
// The owner's to-do list (the desk FRIDAY already keeps) as tools: list, add, finish, change, plan a day, review a week,n// split a goal into steps and hand the tasks to a calendar app. The rows are the To-do panel's own (`ctx.services.tasks`).
// tool.json declares each action (risk, default, params, phrases); the work is in ./lib, with `ctx.services` (the
// desktop) or `ctx.deps` (tests) as its dependencies.
const { create } = require("./lib/task-planner.cjs");
const { depsFromCtx } = require("../../knowledge/knowledge/lib/net.cjs");
const { toolkit } = require("../snippets/lib/local-store.cjs");

const ACTIONS = Object.keys(require("./tool.json").actions);

module.exports = {
  run: toolkit("Tasks & Day Planner", ACTIONS, create, depsFromCtx),
  actions: ACTIONS,
};
