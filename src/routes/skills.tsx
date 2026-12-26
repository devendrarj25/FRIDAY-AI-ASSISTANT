/**
 * Skills: what FRIDAY knows how to do. The page is the shared capability page; what stands here is what only skills have:
 * the kind of a skill, its method, how well it does, and what FRIDAY learned by herself.
 */
import { createFileRoute } from "@tanstack/react-router";
import { GraduationCap, MessageSquareQuote, Puzzle } from "lucide-react";
import { CapabilityPage } from "@/components/friday/capability/CapabilityPage";
import { wordsOf, type CapabilityConfig } from "@/components/friday/capability/capability-config";
import { StatusPill } from "@/components/friday/ui";
import { DeskSkills } from "@/components/friday/skills/DeskSkills";
import { HabitsPanel } from "@/components/friday/skills/HabitsPanel";
import { LearnedSkills } from "@/components/friday/skills/LearnedSkills";
import { MasteryPanel } from "@/components/friday/skills/MasteryPanel";
import { PasteSkill } from "@/components/friday/skills/PasteSkill";
import { PromptsPanel } from "@/components/friday/skills/PromptsPanel";
import { SkillMethod } from "@/components/friday/skills/SkillMethod";
import { SkillOverview } from "@/components/friday/skills/SkillOverview";
import { SkillTestBox } from "@/components/friday/skills/SkillTestBox";
import {
  KIND_HINT,
  KIND_LABEL,
  LEVELS,
  skillMastery,
  type SkillKind,
} from "@/components/friday/skills/skill-model";
import { useSkillsLive, type SkillsLive } from "@/components/friday/skills/use-skills-live";
import { SKILLS_ADDRESS } from "@/lib/friday/skills-sections";

const config: CapabilityConfig<SkillsLive> = {
  kind: "skills",
  words: wordsOf("skill"),
  icon: Puzzle,
  title: "Skills",
  subtitle: "What FRIDAY knows how to do, and what she is learning",
  listTitle: "All Skills",
  address: SKILLS_ADDRESS,
  pinnedField: "skillsPinned",
  searchPlaceholder: "Search skills by what they do, in any language…",
  desktopHint: "Open FRIDAY on your PC to see, switch on and add skills.",
  examples: [
    "Work out the paint for a room from its size",
    "Mere kharche ki list se mahine ka total nikaalo",
    "Turn meeting notes into a list of who does what",
  ],
  add: {
    drop: "Drop a zip, a skill folder, a SKILL.md or a skill.json here",
    shape: "A skill is a folder with SKILL.md, or with skill.json and its code (skill.mjs).",
    rule: "A skill that only reads turns on after its test. One that came from outside as written instructions waits until you have read it.",
    gitExample: "https://github.com/owner/skills-repo",
    samples: ["js"],
  },
  useExtra: useSkillsLive,
  tiles: (tiles, { extra, section, setSection }) => {
    const trying = extra.learned.filter((line) => line.head.meta.status === "candidate").length;
    return [
      ...tiles,
      {
        key: "learned",
        label: "Learned",
        value: extra.learned.length,
        state: trying ? `${trying} to try` : "by herself",
        tone: trying ? "warning" : "muted",
        on: section === "learning",
        does: "Open Learning",
        onPress: () => setSection("learning"),
      },
    ];
  },
  selects: [
    {
      key: "kind",
      label: "Kind",
      options: () => [
        { key: "all", label: "Any kind" },
        ...(Object.keys(KIND_LABEL) as SkillKind[]).map((key) => ({ key, label: KIND_LABEL[key] })),
      ],
      match: (row, kind, page) => page.extra.skillOf(row.id)?.kind === kind,
    },
    {
      key: "level",
      label: "Level",
      options: () => [
        { key: "all", label: "Any level" },
        ...LEVELS.map((level) => ({ key: level, label: level })),
      ],
      match: (row, level, page) => skillMastery(page.usage, row.id).level === level,
    },
  ],
  columns: [
    {
      title: "Kind",
      cell: (row, page) => {
        const kind = page.extra.skillOf(row.id)?.kind;
        const { runs, level, mastery } = skillMastery(page.usage, row.id);
        return (
          <span className="flex flex-col items-start gap-0.5">
            {kind ? (
              <span title={KIND_HINT[kind]}>
                <StatusPill label={KIND_LABEL[kind]} tone="muted" />
              </span>
            ) : (
              <span className="text-note text-muted-foreground">—</span>
            )}
            {runs ? (
              <span className="text-note text-muted-foreground">
                {level} · {mastery}%
              </span>
            ) : null}
          </span>
        );
      },
    },
  ],
  listEnd: ({ extra, askWords }) => <DeskSkills skills={extra.desk} onAsk={askWords} />,
  test: (page, row) => <SkillTestBox key={row?.id ?? "pick"} page={page} row={row} />,
  details: {
    overview: (row, page) => <SkillOverview row={row} page={page} />,
    tabs: [
      {
        key: "method",
        show: (row, page) => page.extra.skillOf(row.id)?.kind === "instructions",
        render: (row, page) => <SkillMethod key={row.id} id={row.id} onRan={page.runsChanged} />,
      },
    ],
  },
  sections: {
    prompts: {
      icon: MessageSquareQuote,
      render: (page) => <PromptsPanel page={page} />,
    },
    learning: {
      icon: GraduationCap,
      badge: ({ extra }) => {
        const trying = extra.learned.filter((line) => line.head.meta.status === "candidate").length;
        return {
          count: extra.learned.length,
          ...(trying ? { warning: `${trying} to try` } : {}),
        };
      },
      render: (page) => (
        <div className="space-y-3">
          <LearnedSkills
            supported={page.supported}
            now={page.now}
            onKept={async (id) => {
              await page.refresh();
              if (id) page.openItem(id);
            }}
          />
          <HabitsPanel
            installed={page.extra.all}
            supported={page.supported}
            now={page.now}
            onMade={async (id) => {
              await page.refresh();
              if (id) page.openItem(id);
            }}
          />
          <MasteryPanel page={page} />
        </div>
      ),
    },
  },
  write: (page) => (
    <PasteSkill
      supported={page.supported}
      onDone={async (id) => {
        await page.refresh();
        if (id) page.openItem(id);
      }}
    />
  ),
};

export const Route = createFileRoute("/skills")({
  head: () => ({
    meta: [
      { title: "Skills — FRIDAY Console" },
      {
        name: "description",
        content:
          "Every FRIDAY skill with what it needs, how well it does, and a test; and what she learned by herself.",
      },
      { property: "og:title", content: "Skills — FRIDAY Console" },
      {
        property: "og:description",
        content: "Skills with tests, versions and learning.",
      },
    ],
  }),
  validateSearch: SKILLS_ADDRESS.parse,
  component: () => <CapabilityPage config={config} />,
});
