/** What the Skills page knows beyond the list: the kind, inputs and examples of each skill, and what FRIDAY learned. */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CapabilityPageState } from "@/components/friday/capability/use-capability-page";
import { deferEffect } from "@/lib/friday/defer-effect";
import { listSkills } from "@/lib/friday/brain/skill-forge";
import type { SkillRow } from "@/lib/friday/brain/skill-router";
import { allSkills } from "@/lib/friday/self/skill-loop";
import { useMemory } from "@/lib/friday/self/use-self";
import { learnedLines } from "./skill-model";

const NONE: SkillRow[] = [];

export function useSkillsLive(page: CapabilityPageState) {
  const { supported, rows } = page;
  const [skills, setSkills] = useState<SkillRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supported) return;
    try {
      setSkills((await listSkills()) as SkillRow[]);
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The skills could not be read.");
    }
  }, [supported]);
  useEffect(() => deferEffect(() => void load()), [load, rows]);

  const skillOf = useMemo(() => {
    const byId = new Map(
      (skills ?? []).flatMap((skill) => [
        [skill.id, skill] as const,
        ...(skill.capabilityId ? [[skill.capabilityId, skill] as const] : []),
      ]),
    );
    return (id: string): SkillRow | undefined => byId.get(id) ?? byId.get(id.split("/").pop()!);
  }, [skills]);
  /** Parts of FRIDAY's own desk that answer like a skill and have no entry in the list. */
  const desk = useMemo(() => {
    const listed = new Set(rows.map((row) => row.id.split("/").pop()));
    return (skills ?? []).filter(
      (skill) => skill.category === "owner-work" && !listed.has(skill.id),
    );
  }, [skills, rows]);

  const { items } = useMemory();
  // `items` is a new array after every change of the memory the learned skills live in.
  const learned = useMemo(() => (items ? learnedLines(allSkills()) : []), [items]);
  return { all: skills ?? NONE, skillOf, desk, error, load, learned };
}

export type SkillsLive = ReturnType<typeof useSkillsLive>;
