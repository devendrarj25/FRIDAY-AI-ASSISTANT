/** The Brain page: numbers that open what they count, what waits for the owner, and one tab per job. */
import {
  Activity,
  BookOpen,
  Brain,
  Lightbulb,
  Moon,
  ScrollText,
  ShieldAlert,
  Users,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { SettleStrip, type SettleItem } from "@/components/friday/capability/SettleStrip";
import { SummaryTiles } from "@/components/friday/capability/SummaryTiles";
import { HudPanel } from "@/components/friday/ui";
import { agentSpecs, identity } from "@/lib/friday/brain-catalog";
import { brain } from "@/lib/friday/brain-engine";
import { identity as ruleBook } from "@/lib/friday/brain/identity";
import { useBrainKnowledge } from "@/lib/friday/brain/use-brain-memory";
import { BRAIN_ADDRESS } from "@/lib/friday/brain-sections";
import { useMemory } from "@/lib/friday/self/use-self";
import { useBrain } from "@/lib/friday/use-brain";
import { useSecondsTick } from "@/lib/friday/use-clock-tick";
import { usePageSection } from "@/lib/friday/use-page-section";
import { memoryRows } from "../memory/memory-rows";
import { ImproveSection, SelfReviewButton } from "./ImproveSection";
import { KnowledgeSection } from "./KnowledgeSection";
import { LogSection } from "./LogSection";
import { NowSection } from "./NowSection";
import { PersonalitySection } from "./PersonalitySection";
import { RolesSection } from "./RolesSection";
import { RulesSection } from "./RulesSection";
import { useIdentity } from "./use-rules";

const ICONS = {
  now: Activity,
  rules: BookOpen,
  personality: Moon,
  knowledge: Brain,
  roles: Users,
  improve: Lightbulb,
  log: ScrollText,
};

export function BrainPage() {
  const navigate = useNavigate();
  const [section, setSection] = usePageSection(BRAIN_ADDRESS);
  const state = useBrain();
  // The same rows the Memory page lists.
  const memories = memoryRows(useMemory().items, state.memory);
  const knowledge = useBrainKnowledge();
  const { rules } = useIdentity();
  // Keeps the "last write" labels honest without drawing the page on every frame.
  useSecondsTick(15);

  const rulesOn = rules.filter((rule) => rule.enabled && rule.approved);
  const proposed = rules.filter((rule) => !rule.approved);
  const roles = agentSpecs.filter((role) => state.agentsEnabled[role.id]).length;
  const suggestions = state.suggestions.filter((row) => row.state === "pending");
  const { requests, avgMs, toolCalls, approvals } = state.stats;

  const settle: SettleItem[] = [
    ...knowledge.consent.map((ask) => ({
      id: `consent:${ask.id}`,
      text: `Remember for good: ${ask.title}`,
      detail: ask.body,
      tone: "approval" as const,
      action: { label: "Look", run: () => setSection("knowledge") },
    })),
    ...proposed.map((rule) => ({
      id: `rule:${rule.id}`,
      text: `New rule? ${rule.text.slice(0, 90)}`,
      detail: "FRIDAY proposed it after you corrected her.",
      tone: "approval" as const,
      action: { label: "Approve", run: () => ruleBook.approveRule(rule.id) },
      why: () => void navigate(BRAIN_ADDRESS.link({ section: "rules", item: rule.id }) as never),
    })),
    ...suggestions
      .filter((row) => row.impact === "high")
      .map((row) => ({
        id: `suggestion:${row.id}`,
        text: row.title,
        detail: row.rationale,
        tone: "warning" as const,
        action: { label: "Look", run: () => setSection("improve") },
      })),
  ];

  return (
    <AppShell
      title="Brain"
      subtitle={`${identity.name} · how she thinks, what she follows and what she learned`}
      importStrip={false}
      actions={<SelfReviewButton onFound={() => setSection("improve")} />}
    >
      <div className="space-y-3">
        <SummaryTiles
          label="Brain at a glance"
          tiles={[
            {
              key: "core",
              label: "Brain core",
              value: state.activeRunId ? "Thinking" : "Active",
              state: requests ? `${requests} × ${(avgMs / 1000).toFixed(1)}s` : "idle",
              tone: "primary",
              on: section === "now",
              does: "Open Now",
              onPress: () => setSection("now"),
            },
            {
              key: "rules",
              label: "Rules",
              value: rulesOn.length,
              state: `${rulesOn.filter((rule) => rule.source !== "seed").length} yours`,
              tone: "accent",
              on: section === "rules",
              does: "Open the rule book",
              onPress: () => setSection("rules"),
            },
            {
              key: "learned",
              label: "Learned",
              value: knowledge.entries.length,
              state: knowledge.consent.length
                ? `${knowledge.consent.length} await your yes`
                : "from real runs",
              tone: knowledge.consent.length ? "warning" : "muted",
              on: section === "knowledge",
              does: "Open Knowledge",
              onPress: () => setSection("knowledge"),
            },
            {
              key: "memories",
              label: "Memories",
              value: memories.length,
              state: `${memories.filter((row) => row.pinned).length} pinned`,
              tone: "magenta",
              does: "Open the Memory page",
              onPress: () => void navigate({ to: "/memory" }),
            },
            {
              key: "roles",
              label: "Brain roles",
              value: roles,
              state: `${agentSpecs.length} defined`,
              tone: "accent",
              on: section === "roles",
              does: "Open Roles and schedule",
              onPress: () => setSection("roles"),
            },
            {
              key: "suggestions",
              label: "Suggestions",
              value: suggestions.length,
              state: suggestions.length ? "await your yes" : "nothing open",
              tone: suggestions.length ? "warning" : "muted",
              on: section === "improve",
              does: "Open Improve",
              onPress: () => setSection("improve"),
            },
            {
              key: "calls",
              label: "Tool calls",
              value: toolCalls,
              state: `${approvals} approvals`,
              tone: "warning",
              on: section === "log",
              does: "Open the log",
              onPress: () => setSection("log"),
            },
          ]}
        />

        {state.approval ? (
          <HudPanel title="Approval required" hint={state.approval.risk}>
            <div className="flex flex-wrap items-start gap-3">
              <ShieldAlert className="mt-0.5 size-4 text-warning" />
              <div className="min-w-0 flex-1">
                <p className="text-sm">
                  {identity.name} wants to run{" "}
                  <span className="font-mono text-primary">{state.approval.tool}</span>
                </p>
                <p className="mt-1 text-meta text-muted-foreground">
                  risk: {state.approval.risk} · {state.approval.reason}
                </p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => brain.approve(false)}>
                  Deny
                </Button>
                <Button size="sm" onClick={() => brain.approve(true)}>
                  Allow once
                </Button>
              </div>
            </div>
          </HudPanel>
        ) : null}
        <SettleStrip items={settle} />

        <SectionPageTabs
          address={BRAIN_ADDRESS}
          label="Brain sections"
          value={section}
          onChange={setSection}
          icons={ICONS}
          badges={{
            rules: {
              count: rulesOn.length,
              ...(proposed.length ? { warning: `${proposed.length} wait for your yes` } : {}),
            },
            knowledge: {
              count: knowledge.entries.length,
              ...(knowledge.consent.length
                ? { warning: `${knowledge.consent.length} await your consent` }
                : {}),
            },
            ...(suggestions.length ? { improve: { count: suggestions.length } } : {}),
          }}
        />
        <SectionPanel address={BRAIN_ADDRESS} value={section}>
          {section === "rules" ? (
            <RulesSection />
          ) : section === "personality" ? (
            <PersonalitySection />
          ) : section === "knowledge" ? (
            <KnowledgeSection />
          ) : section === "roles" ? (
            <RolesSection />
          ) : section === "improve" ? (
            <ImproveSection />
          ) : section === "log" ? (
            <LogSection />
          ) : (
            <NowSection />
          )}
        </SectionPanel>
        <AskFridayPanel
          page="brain"
          about="Ask what she is doing, why she answered the way she did, or tell her a rule. It is the same chat as the main window."
          placeholder={`Give ${identity.name} a goal, or say “add a rule: …”`}
        />
      </div>
    </AppShell>
  );
}
