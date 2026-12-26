/**
 * FRIDAY · projects by chat and voice
 *
 * Lists, makes, opens, archives, renames, protects and deletes the owner's projects from one line. The project engine
 * stays the only store; every answer says what happened there. A deletion asks for a yes, the rest can be taken back.
 */
import { collections } from "../collections";
import { projectWorkspaces, type ProjectWorkspace } from "../project-workspace-engine";
import { parseProjectCommand, type ProjectCommand } from "./project-commands";
import type { SectionOptions, SectionResult } from "./section-managers";
import type { ToolManagementResult } from "./tool-manager";

const say = (
  kind: ToolManagementResult["kind"],
  ok: boolean,
  text: string,
  more: Partial<SectionResult> = {},
): SectionResult => ({ handled: true, kind, ok, text, about: "project", ...more });
const PAGE = { label: "Open Projects", route: "/projects" };
const open = (row: { id: string; name: string }) => ({
  label: `Open ${row.name}`,
  route: `/projects?item=${encodeURIComponent(row.id)}`,
});
const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const protectedRow = (row: ProjectWorkspace) => row.handsOffAuto || row.preferences.handsOffAuto;
const names = (rows: readonly { name: string }[]) => rows.map((row) => row.name).join(", ");

function describe(row: ProjectWorkspace): string {
  const given = collections
    .getSnapshot()
    .items.filter((set) => set.given.some((to) => to.kind === "project" && to.id === row.id));
  return [
    `${row.name} is a ${row.kind} project${row.archived ? ", archived" : row.id === projectWorkspaces.activeId() ? ", in use now" : ""}${protectedRow(row) ? ", hands-off for Auto mode" : ""}.`,
    row.rootPath ? `Its folder: ${row.rootPath}.` : "",
    row.instructions.trim()
      ? `Instructions: ${row.instructions.trim().slice(0, 240)}${row.instructions.trim().length > 240 ? "…" : ""}`
      : "It has no instructions yet.",
    `It holds ${count(row.knowledge.length, "fact")} and ${count(row.sources.length, "source")}${given.length ? `, and reads ${names(given)}` : ""}.`,
    row.activity.lastFiles.length
      ? `Last files: ${row.activity.lastFiles.slice(0, 5).join(", ")}.`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

let toRemove: { id: string; name: string } | null = null;
const YES =
  /^\s*(?:yes|yeah|yep|ok(?:ay)?|sure|do it|go ahead|haan?|ha|ji|kar do|theek hai|हाँ|हां|जी|कर दो|ठीक है)[\s.!।]*$/iu;

async function carryOut(command: ProjectCommand): Promise<SectionResult> {
  const all = projectWorkspaces.list(true);
  if (command.op === "list") {
    const live = all.filter((row) => !row.archived);
    if (!live.length)
      return say(
        "list",
        true,
        'You have no project yet. Say "create a project called Site" to start one.',
        { links: [PAGE] },
      );
    const active = live.find((row) => row.id === projectWorkspaces.activeId());
    return say(
      "list",
      true,
      `You have ${count(live.length, "project")}: ${names(live.slice(0, 20))}.${active ? ` ${active.name} is in use.` : " None is in use."}${all.length > live.length ? ` ${all.length - live.length} archived.` : ""}`,
      { links: [PAGE] },
    );
  }
  if (command.op === "create") {
    if (all.some((row) => row.name.toLowerCase() === command.name.toLowerCase()))
      return say("create", false, `There is already a project called ${command.name}.`, {
        links: [PAGE],
      });
    const before = projectWorkspaces.activeId();
    const made = await projectWorkspaces.add({
      name: command.name,
      ...(command.kind ? { kind: command.kind } : {}),
    });
    if (!made.ok || !made.item)
      return say("create", false, `The project was not made: ${made.error}`);
    const { id, name, rootPath } = made.item;
    return say(
      "create",
      true,
      `Made the project ${name}. It is in use now.${rootPath ? ` Its folder: ${rootPath}.` : ""} Tell me how to work in it under Instructions.`,
      {
        links: [open(made.item)],
        undo: async () => {
          const gone = await projectWorkspaces.discard(id);
          projectWorkspaces.setActive(before);
          return gone.ok
            ? { ok: true, text: `The project ${name} is gone again.` }
            : { ok: false, text: `It could not be taken back: ${gone.error}` };
        },
      },
    );
  }
  if (command.op === "archived") {
    const put = all.filter((row) => row.archived);
    return say(
      "list",
      true,
      put.length
        ? `${count(put.length, "archived project")}: ${names(put.slice(0, 20))}. Say “bring back the ${put[0]!.name} project” to use one again.`
        : "No project is archived.",
      { links: [PAGE] },
    );
  }
  if (command.op === "unknown")
    return say(
      "describe",
      false,
      `You have no project called ${command.name}.${all.length ? ` There ${all.length === 1 ? "is" : "are"}: ${names(all.slice(0, 12))}.` : ` Say "create a project called ${command.name}" to start it.`}`,
      { links: [PAGE] },
    );
  if (command.op === "leave") {
    const active = projectWorkspaces.active();
    const named = command.id ? all.find((row) => row.id === command.id) : undefined;
    if (named && named.id !== active?.id)
      return say("disable", true, `${named.name} is not in use.`, { links: [open(named)] });
    if (!active) return say("disable", true, "No project is in use.", { links: [PAGE] });
    projectWorkspaces.setActive(null);
    return say(
      "disable",
      true,
      `${active.name} is no longer in use. Chat does not read its instructions now.`,
      {
        links: [open(active)],
        undo: async () => {
          projectWorkspaces.setActive(active.id);
          return { ok: true, text: `${active.name} is in use again.` };
        },
      },
    );
  }
  if (command.op === "rename-active") {
    const active = projectWorkspaces.active();
    return active
      ? carryOut({ op: "rename", id: active.id, name: command.name })
      : say("edit", false, "No project is in use. Say which one: “rename the Site project to …”.", {
          links: [PAGE],
        });
  }
  const row = all.find((item) => item.id === command.id)!;
  switch (command.op) {
    case "show":
      return say("describe", true, describe(row), { links: [open(row)] });
    case "use": {
      const before = projectWorkspaces.activeId();
      if (row.archived) projectWorkspaces.archive(row.id, false);
      projectWorkspaces.setActive(row.id);
      return say(
        "enable",
        true,
        `${row.name} is in use: I read its instructions, knowledge and sources with every question.${row.archived ? " It is out of the archive." : ""}`,
        {
          links: [open(row)],
          undo: async () => {
            if (row.archived) projectWorkspaces.archive(row.id, true);
            projectWorkspaces.setActive(before);
            return { ok: true, text: `${row.name} is not in use any more.` };
          },
        },
      );
    }
    case "archive":
    case "unarchive": {
      const on = command.op === "archive";
      if (row.archived === on)
        return say("edit", true, `${row.name} is ${on ? "already archived" : "not archived"}.`, {
          links: [open(row)],
        });
      projectWorkspaces.archive(row.id, on);
      return say(
        "edit",
        true,
        on ? `${row.name} is archived. Nothing was deleted.` : `${row.name} is back.`,
        {
          links: [open(row)],
          undo: async () => {
            projectWorkspaces.archive(row.id, !on);
            return {
              ok: true,
              text: on ? `${row.name} is back.` : `${row.name} is archived again.`,
            };
          },
        },
      );
    }
    case "hands-off": {
      projectWorkspaces.setHandsOff(row.id, command.on);
      return say(
        "edit",
        true,
        command.on
          ? `Hands off ${row.name}: Auto mode and background agents change nothing there. Asking me in Chat still works.`
          : `Auto mode may help in ${row.name} again, under the usual permissions.`,
        {
          links: [open(row)],
          undo: async () => {
            projectWorkspaces.setHandsOff(row.id, !command.on);
            return { ok: true, text: "It is as it was." };
          },
        },
      );
    }
    case "rename": {
      if (
        all.some(
          (item) => item.id !== row.id && item.name.toLowerCase() === command.name.toLowerCase(),
        )
      )
        return say("edit", false, `There is already a project called ${command.name}.`, {
          links: [open(row)],
        });
      projectWorkspaces.save({ id: row.id, name: command.name });
      return say("edit", true, `${row.name} is now called ${command.name}.`, {
        links: [open({ id: row.id, name: command.name })],
        undo: async () => {
          projectWorkspaces.save({ id: row.id, name: row.name });
          return { ok: true, text: `It is called ${row.name} again.` };
        },
      });
    }
    case "note": {
      const before = row.knowledge;
      projectWorkspaces.addKnowledge(row.id, {
        title: command.text.slice(0, 48),
        text: command.text,
        useInChat: true,
      });
      return say("edit", true, `Noted in ${row.name}. It is used in that project only.`, {
        links: [open(row)],
        undo: async () => {
          projectWorkspaces.save({ id: row.id, knowledge: before });
          return { ok: true, text: "The note is gone again." };
        },
      });
    }
    case "remove": {
      toRemove = { id: row.id, name: row.name };
      const own = row.rootPath.replace(/\\/g, "/").includes(`/projects/${row.id}/`);
      return say(
        "remove",
        true,
        `Delete the project ${row.name}? ${own ? "Its instructions, knowledge and the files made in it go to the Recycle Bin." : `Its instructions and knowledge are deleted; ${row.rootPath ? `your folder ${row.rootPath} stays` : "it has no folder"}.`} Say yes to delete it, or "archive the ${row.name} project" to only hide it.`,
        { asks: true, chips: [{ label: "Yes, delete it", prompt: "yes" }], links: [open(row)] },
      );
    }
  }
}

export const projectManager = {
  async manage(line: string, _options: SectionOptions): Promise<SectionResult | null> {
    toRemove = null;
    const command = parseProjectCommand(line, projectWorkspaces.list(true));
    return command ? carryOut(command) : null;
  },
  async answer(line: string): Promise<SectionResult | null> {
    const asked = toRemove;
    toRemove = null;
    if (!asked || !YES.test(line)) return null;
    const done = await projectWorkspaces.discard(asked.id);
    return done.ok
      ? say(
          "remove",
          true,
          `The project ${asked.name} is deleted.${done.binned ? " It is in the Recycle Bin." : ""}`,
          { links: [PAGE] },
        )
      : say("remove", false, `${asked.name} was not deleted: ${done.error}`, { links: [PAGE] });
  },
};
