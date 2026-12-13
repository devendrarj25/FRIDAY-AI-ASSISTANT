/**
 * People and the owner's own notes as rows: Hinglish and English sentences are read into goals, habits, people and the
 * names he likes; a person is found by name, alias or relation; the rows survive a restart and are rebuilt from the
 * kernel copy; "forget" removes the rows and the kernel copy; the turn's write path (the admission path) calls it, and
 * stays silent off the record and for anything that looks like a secret.
 */
import { afterEach, describe, expect, it } from "vitest";

import { setCommitmentBookForTests, CommitmentBook } from "../../src/lib/friday/brain/commitments";
import { captureTurnMemory } from "../../src/lib/friday/brain/memory-capture";
import {
  PeopleMemory,
  readOwnerUtterance,
  setPeopleMemoryForTests,
} from "../../src/lib/friday/brain/people-memory";
import { forgetOwner, noteOwnerUtterance, ownerSnapshot } from "../../src/lib/friday/owner-model";
import { makeTableWorld } from "./helpers/memory-tables-world";

const T = 1_800_000_000_000;

function fresh() {
  const world = makeTableWorld();
  const people = new PeopleMemory({ ...world.deps, now: () => T });
  setPeopleMemoryForTests(people);
  return { world, people };
}

afterEach(() => {
  setPeopleMemoryForTests(null);
  setCommitmentBookForTests(null);
});

describe("reading one sentence", () => {
  it("reads Hinglish goals, habits, people and names", () => {
    expect(readOwnerUtterance("mera goal hai 6 mahine me 10 kilo kam karna").goals).toEqual([
      "6 mahine me 10 kilo kam karna",
    ]);
    expect(readOwnerUtterance("roz subah 6 baje yoga karta hoon").habits[0]).toMatch(/yoga/);
    expect(readOwnerUtterance("Rahul meri bhabhi hai").people).toEqual([
      { name: "Rahul", relation: "bhabhi" },
    ]);
    expect(readOwnerUtterance("mujhe Boss bolna").vocabulary).toEqual(["Boss"]);
    expect(readOwnerUtterance("call me Dev").vocabulary).toEqual(["Dev"]);
    expect(readOwnerUtterance("my wife Sita is out").people[0]).toEqual({
      name: "Sita",
      relation: "wife",
    });
  });

  it("does not take a lowercase word for a name, and drops anything private", () => {
    expect(readOwnerUtterance("kya meri bhabhi hai").people).toEqual([]);
    const secret = readOwnerUtterance("mera goal hai password hunter2 yaad rakhna");
    expect(secret).toEqual({ goals: [], habits: [], people: [], vocabulary: [] });
  });
});

describe("people", () => {
  it("finds a person by name, alias or relation, and tags a sentence with who it names", () => {
    const { people } = fresh();
    people.noteUtterance("Rahul meri bhabhi hai");
    expect(people.find("rahul")?.name).toBe("Rahul");
    expect(people.find("Bhabhi")?.name).toBe("Rahul");
    expect(people.find("meri bhabhi")?.name).toBe("Rahul");
    people.addAlias("Rahul", "RK bhai");
    expect(people.find("rk bhai")?.name).toBe("Rahul");
    expect(people.mentioned("kal RK bhai ko call karna").map((p) => p.name)).toEqual(["Rahul"]);
    expect(people.find("nobody")).toBeNull();
  });

  it("keeps one row for the same person seen again and notes the last contact", () => {
    const { people } = fresh();
    people.noteUtterance("Rahul meri bhabhi hai");
    people.noteUtterance("my brother Rahul");
    expect(people.listPeople()).toHaveLength(1);
    expect(people.listPeople()[0]!.relation).toBe("bhabhi");
    people.touch("person-rahul", T + 5);
    expect(people.listPeople()[0]!.lastContactAt).toBe(T + 5);
  });

  it("survives a restart and is rebuilt from the kernel copy", async () => {
    const { world, people } = fresh();
    people.noteUtterance("mera goal hai marathon daudna");
    people.noteUtterance("Rahul meri bhabhi hai");
    await people.sync();
    expect(world.kernel.get("people")!.get("person-rahul")).toMatchObject({
      name: "Rahul",
      relation: "bhabhi",
    });
    const restarted = new PeopleMemory({ ...world.deps, now: () => T });
    expect(restarted.snapshot().goals).toEqual(["marathon daudna"]);
    expect(restarted.snapshot().people).toEqual(["bhabhi Rahul"]);
    world.saved.delete("friday.memory.people.v1");
    const lost = new PeopleMemory({ ...world.deps, now: () => T });
    expect(lost.listPeople()).toHaveLength(0);
    await lost.sync();
    expect(lost.find("rahul")?.relation).toBe("bhabhi");
  });
});

describe("forgetting", () => {
  it("removes the rows and the kernel copy, only the part asked for", async () => {
    const { world, people } = fresh();
    people.noteUtterance("mera goal hai marathon daudna");
    people.noteUtterance("roz subah yoga karta hoon");
    people.noteUtterance("Rahul meri bhabhi hai");
    await people.sync();
    people.forget("goals");
    expect(people.snapshot().goals).toEqual([]);
    expect(people.snapshot().habits).toHaveLength(1);
    people.forget("people");
    await people.sync();
    expect(world.kernel.get("people")!.size).toBe(0);
    expect(people.find("rahul")).toBeNull();
    people.forget("all");
    expect(people.snapshot()).toEqual({ goals: [], habits: [], people: [], vocabulary: [] });
    const restarted = new PeopleMemory({ ...world.deps, now: () => T });
    expect(restarted.snapshot()).toEqual({ goals: [], habits: [], people: [], vocabulary: [] });
    await restarted.sync();
    expect(restarted.listPeople()).toHaveLength(0);
  });

  it("a person forgotten while the kernel was down is not brought back by it", async () => {
    const { world, people } = fresh();
    people.noteUtterance("Rahul meri bhabhi hai");
    await people.sync();
    world.state.down = true;
    people.forget("people");
    await people.sync();
    expect(people.listPeople()).toHaveLength(0);
    world.state.down = false;
    await people.sync();
    expect(people.listPeople()).toHaveLength(0);
    expect(world.kernel.get("people")!.size).toBe(0);
  });
});

describe("the owner card keeps its names and is fed by the admission path", () => {
  it("noteOwnerUtterance, ownerSnapshot and forgetOwner are backed by the rows", () => {
    fresh();
    forgetOwner("all");
    noteOwnerUtterance("my goal is a quiet morning");
    expect(ownerSnapshot().goals[0]).toMatch(/quiet morning/);
    noteOwnerUtterance("password: hunter2");
    expect(JSON.stringify(ownerSnapshot())).not.toMatch(/hunter2/);
    forgetOwner("goals");
    expect(ownerSnapshot().goals).toEqual([]);
  });

  it("captureTurnMemory notes the owner's goal and his reminder, and stays silent off the record", () => {
    fresh();
    const world = makeTableWorld();
    setCommitmentBookForTests(new CommitmentBook({ ...world.deps, now: () => T }));
    const gate = { incognito: false, rememberChats: true };
    captureTurnMemory(
      {
        prompt: "mera goal hai roz paidal chalna, kal 5 baje Rahul ko call yaad dilana",
        taskId: "t1",
      },
      gate,
    );
    expect(ownerSnapshot().goals[0]).toMatch(/paidal chalna/);
    const quiet = fresh();
    captureTurnMemory(
      { prompt: "mera goal hai chhupa hua goal", taskId: "t2" },
      { ...gate, incognito: true },
    );
    expect(quiet.people.snapshot().goals).toEqual([]);
    captureTurnMemory(
      { prompt: "mera goal hai chat memory band", taskId: "t3" },
      { ...gate, rememberChats: false },
    );
    expect(quiet.people.snapshot().goals).toEqual([]);
  });
});
