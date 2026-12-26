import { useSyncExternalStore, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { BookOpen, Bot, MessageSquare, MessageSquareText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { HudPanel, SegmentedControl, ToggleRow } from "@/components/friday/ui";
import { brain as brainStore } from "@/lib/friday/brain-engine";
import {
  identity,
  type AnswerFormat,
  type ReplyEmoji,
  type ReplyHumour,
  type ReplyLanguage,
  type ReplyTone,
  type WhenUncertain,
} from "@/lib/friday/brain/identity";
import { userProfile, type AddressAs } from "@/lib/friday/brain/user-profile";
import { PROJECT_IDENTITY } from "@/lib/friday/brain/project-identity";
import { useBrain } from "@/lib/friday/use-brain";
import { preferences, DEFAULT_PREFERENCES } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useModels } from "@/lib/friday/use-models";
import {
  modelRegistry,
  QUALITY_TARGETS,
  QUALITY_TARGET_LABELS,
  ROUTE_MODES,
  ROUTE_MODE_LABELS,
  ROUTE_MODE_HINTS,
  ROUTE_STRATEGIES,
  ROUTE_STRATEGY_LABELS,
  type RouteStrategy,
} from "@/lib/friday/model-registry";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { modelById, type RoutingTask } from "@/lib/friday/model-catalog";
import { Field, EditField, SelectField } from "@/components/friday/settings/fields";
import { SettingLinks } from "@/components/friday/settings/SettingLinks";
import { DEVICES_ADDRESS } from "@/lib/friday/devices-sections";
import type { AiTab } from "@/lib/friday/settings-sections";
import { toast } from "sonner";

/** One plain line per shape: what runs, and in what order, for a chat or a spoken turn. */
const ROUTE_STRATEGY_HINTS: Record<RouteStrategy, string> = {
  auto: "FRIDAY picks the shape for the task.",
  single: "One model answers.",
  fallback: "The best model answers; the next one steps in if it fails.",
  parallel: "Picked models answer together, one result is kept.",
  race: "Picked models start together and the first good answer wins.",
  hedge: "A backup starts only if the first model is slow to begin.",
  cascade: "A quick local model first, a stronger or cloud one if the answer is weak.",
  "cascade-down": "Cloud first, a local model if the cloud is slow, offline or fails.",
  pipeline: "One model drafts, the next refines.",
  "primary-critic": "One model answers, another reviews it.",
  "primary-verifier": "One model answers, another verifies it.",
  "candidate-judge": "Several answer, one model judges.",
};

/** A choice of a few words, all in sight, with what the chosen one does under it. */
function ChoiceBlock<T extends string>({
  label,
  value,
  options,
  onChange,
  children,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ id: T; label: string }>;
  onChange: (value: T) => void;
  children?: ReactNode;
}) {
  return (
    <div>
      <p className="label-xs text-muted-foreground">{label}</p>
      <SegmentedControl
        label={label}
        value={value}
        options={options}
        onChange={onChange}
        className="friday-seg-wrap mt-2 w-fit max-w-full flex-wrap"
      />
      {children ? <p className="mt-2 text-note text-muted-foreground">{children}</p> : null}
    </div>
  );
}

/** AI settings: who the owner is, how she talks, how she answers and which model answers. */
export function AISettings({ tab }: { tab: AiTab }) {
  if (tab === "personality") return <PersonalityTab />;
  if (tab === "answers") return <AnswersTab />;
  if (tab === "routing") return <RoutingTab />;
  return <YouTab />;
}

function YouTab() {
  const userState = useSyncExternalStore(
    userProfile.subscribe,
    userProfile.getSnapshot,
    userProfile.getSnapshot,
  );
  return (
    <>
      <HudPanel title="You" hint="what she knows about you">
        <p className="mt-1 text-note text-muted-foreground">
          Saved about you — also by telling FRIDAY. Not the project owner.
        </p>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <EditField
            label="Preferred name (optional)"
            value={userState.preferredName}
            onChange={(value) => userProfile.update({ preferredName: value })}
          />
          <SelectField
            label="Address me as"
            value={userState.addressAs}
            options={[
              { value: "sir", label: "Sir" },
              { value: "boss", label: "Boss" },
              { value: "none", label: "Don't use an honorific" },
              { value: "custom", label: "Custom" },
            ]}
            onChange={(value) => userProfile.update({ addressAs: value as AddressAs })}
          />
        </div>
        {userState.addressAs === "custom" ? (
          <div className="mt-3">
            <EditField
              label="Custom honorific"
              value={userState.customHonorific}
              onChange={(value) => userProfile.update({ customHonorific: value })}
            />
          </div>
        ) : null}
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <EditField
            label="Work / role"
            value={userState.occupation}
            onChange={(value) => userProfile.update({ occupation: value })}
          />
          <EditField
            label="Location"
            value={userState.location}
            onChange={(value) => userProfile.update({ location: value })}
          />
          <EditField
            label="Languages you speak"
            value={userState.languages}
            onChange={(value) => userProfile.update({ languages: value })}
          />
        </div>
        <p className="label-xs mt-3 text-muted-foreground">About you</p>
        <Textarea
          aria-label="About you"
          value={userState.about}
          onChange={(e) => userProfile.update({ about: e.target.value })}
          placeholder="Anything she should know about you — work, language, habits. Not used as a greeting name."
          className="mt-2 min-h-24 border-primary/25 bg-surface font-mono text-xs"
        />
        <p className="label-xs mt-3 text-muted-foreground">Standing notes</p>
        <Textarea
          aria-label="Standing notes"
          value={userState.notes}
          onChange={(e) => userProfile.update({ notes: e.target.value })}
          placeholder='Facts to keep — same store as saying "remember that …".'
          className="mt-2 min-h-24 border-primary/25 bg-surface font-mono text-xs"
        />
        <ToggleRow
          label="Use my name when addressing me"
          hint="Off by default. Honorifics (sir / Boss) stay; your name stays out of hi/bye."
          on={userState.useNameInAddress}
          onToggle={() => userProfile.update({ useNameInAddress: !userState.useNameInAddress })}
        />
      </HudPanel>
      <HudPanel title="Project identity (fixed)">
        <p className="mt-1 text-note text-muted-foreground">
          Creator, publisher and copyright. Cannot be changed here or by telling FRIDAY.
        </p>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <Field label="Project owner (fixed)" value={PROJECT_IDENTITY.publisher} />
          <Field label="GitHub" value={PROJECT_IDENTITY.github} />
          <Field label="Copyright (fixed)" value={PROJECT_IDENTITY.copyright} />
        </div>
      </HudPanel>
    </>
  );
}

const useIdentityState = () =>
  useSyncExternalStore(identity.subscribe, identity.getSnapshot, identity.getSnapshot);

function PersonalityTab() {
  const prefs = usePreferences();
  const identityState = useIdentityState();
  return (
    <HudPanel title="How she talks" icon={MessageSquare} hint="the same as telling her in chat">
      <p className="mt-1 text-note text-muted-foreground">
        How she behaves. Same store as telling her in chat. Not your profile, not the publisher.
      </p>
      <p className="label-xs mt-3 text-muted-foreground">Personality</p>
      <Textarea
        value={prefs.fields["personality"] ?? ""}
        onChange={(e) => preferences.setField("personality", e.target.value)}
        className="mt-2 min-h-32 border-primary/25 bg-surface font-mono text-xs"
      />
      <div className="mt-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            preferences.setField("personality", DEFAULT_PREFERENCES.fields["personality"] ?? "");
            toast.success("Personality notes restored");
          }}
        >
          Reset personality notes
        </Button>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <SelectField
          label="Tone"
          value={identityState.profile.tone}
          options={[
            { value: "warm", label: "Warm" },
            { value: "professional", label: "Professional" },
            { value: "playful", label: "Playful" },
            { value: "direct", label: "Direct" },
          ]}
          onChange={(value) => identity.updateProfile({ tone: value as ReplyTone })}
        />
        <SelectField
          label="Humour"
          value={identityState.profile.humour}
          options={[
            { value: "none", label: "None" },
            { value: "light", label: "Light" },
            { value: "dry", label: "Dry" },
          ]}
          onChange={(value) => identity.updateProfile({ humour: value as ReplyHumour })}
        />
        <SelectField
          label="Emoji"
          value={identityState.profile.emoji}
          options={[
            { value: "off", label: "Off" },
            { value: "sparse", label: "Sparse" },
            { value: "on", label: "On" },
          ]}
          onChange={(value) => identity.updateProfile({ emoji: value as ReplyEmoji })}
        />
        <SelectField
          label="Reply language"
          value={identityState.profile.replyLanguage}
          options={[
            { value: "follow-user", label: "Follow what I write" },
            { value: "hinglish", label: "Hinglish" },
            { value: "english", label: "English" },
            { value: "hindi", label: "Hindi" },
          ]}
          onChange={(value) => identity.updateProfile({ replyLanguage: value as ReplyLanguage })}
        />
      </div>
      <SettingLinks
        lead="Her voice:"
        items={[
          { label: "Mood, warmth and talkativeness", section: "voice", tab: "speaking" },
          {
            label: "Speak replies in Auto mode",
            section: "voice",
            tab: "overview",
            setting: "Speak FRIDAY's replies out loud in auto mode",
          },
        ]}
      />
    </HudPanel>
  );
}

function AnswersTab() {
  const brainState = useBrain();
  const identityState = useIdentityState();
  return (
    <>
      <HudPanel
        title="Answers"
        icon={MessageSquareText}
        hint="for every model, on this PC and online"
      >
        <div className="space-y-4">
          <ChoiceBlock
            label="Answer style"
            value={identityState.profile.responseStyle}
            options={[
              { id: "brief", label: "Brief" },
              { id: "balanced", label: "Balanced" },
              { id: "detailed", label: "Detailed" },
            ]}
            onChange={(responseStyle) => identity.updateProfile({ responseStyle })}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              label="Answer format"
              value={identityState.profile.answerFormat}
              options={[
                { value: "auto", label: "Auto" },
                { value: "prose", label: "Prose" },
                { value: "bullets", label: "Bullets" },
              ]}
              onChange={(value) => identity.updateProfile({ answerFormat: value as AnswerFormat })}
            />
            <SelectField
              label="When uncertain"
              value={identityState.profile.whenUncertain}
              options={[
                { value: "ask", label: "Ask me" },
                { value: "guess-and-flag", label: "Guess and flag" },
                { value: "say-unknown", label: "Say you don't know" },
              ]}
              onChange={(value) =>
                identity.updateProfile({ whenUncertain: value as WhenUncertain })
              }
            />
          </div>
          <ToggleRow
            label="Show her reasoning steps in replies"
            on={identityState.profile.showReasoning}
            onToggle={() =>
              identity.updateProfile({ showReasoning: !identityState.profile.showReasoning })
            }
          />
          <div>
            {" "}
            <p className="label-xs text-muted-foreground">Custom instructions</p>
            <Textarea
              value={identityState.profile.customInstructions}
              placeholder="Anything she should always do or never do — how to address you, formats you prefer, tools to avoid."
              onChange={(e) => identity.updateProfile({ customInstructions: e.target.value })}
              className="mt-2 min-h-24 border-primary/25 bg-surface font-mono text-xs"
            />
          </div>
        </div>
      </HudPanel>
      <HudPanel title="What an answer may use" icon={BookOpen}>
        <ToggleRow
          label="Use FRIDAY's knowledge base for context"
          on={brainState.settings.useKnowledge}
          onToggle={() => brainStore.toggleSetting("useKnowledge")}
        />
        <ToggleRow
          label="Use project memory (workspace context)"
          on={brainState.settings.useProjectMemory}
          onToggle={() => brainStore.toggleSetting("useProjectMemory")}
        />
        <ToggleRow
          label="Confirm before consequential actions"
          on={brainState.settings.confirmImportant}
          onToggle={() => brainStore.toggleSetting("confirmImportant")}
        />
        <SettingLinks
          lead="In their own place:"
          items={[
            {
              label: "Remember conversations automatically",
              section: "memory",
              setting: "Remember conversations automatically",
            },
            { label: "Learning and self-improvement", section: "brain" },
            {
              label: "FRIDAY on your phone",
              to: DEVICES_ADDRESS.path,
              search: { section: "companion" },
            },
          ]}
        />
      </HudPanel>
    </>
  );
}

function RoutingTab() {
  const navigate = useNavigate();
  const brainState = useBrain();
  const modelsState = useModels();
  const registry = useModelRegistry();
  const routedLabel = (task: RoutingTask) => {
    const id = modelsState.routing[task];
    if (!id) return task === "speech" ? "auto" : "not routed";
    return modelById.get(id)?.name ?? id;
  };
  const brainModel = modelById.get(modelsState.routing.brain ?? "");
  const contextLabel = brainModel
    ? `${brainModel.name} · ${brainModel.ctxK}k context`
    : "no brain model routed";

  return (
    <>
      <HudPanel
        title="Who answers"
        icon={Bot}
        hint="live from Models"
        actions={
          <Button size="sm" variant="outline" onClick={() => navigate({ to: "/models" })}>
            Open Models →
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Brain role model" value={routedLabel("brain")} />
          <Field label="Coder role model" value={routedLabel("coding")} />
          <Field label="Research role model" value={routedLabel("research")} />
          <Field label="Embeddings" value={routedLabel("embedding")} />
          <Field label="Routed brain context" value={contextLabel} />
        </div>
      </HudPanel>
      <HudPanel title="Routing" hint="chat and voice follow the same choice">
        <div className="space-y-4">
          <ChoiceBlock
            label="Routing mode"
            value={registry.routeMode}
            options={ROUTE_MODES.map((id) => ({ id, label: ROUTE_MODE_LABELS[id] }))}
            onChange={(mode) => modelRegistry.setRouteMode(mode)}
          >
            {ROUTE_MODE_HINTS[registry.routeMode]}
          </ChoiceBlock>
          <ChoiceBlock
            label="Quality target"
            value={registry.qualityTarget}
            options={QUALITY_TARGETS.map((id) => ({ id, label: QUALITY_TARGET_LABELS[id] }))}
            onChange={(target) => modelRegistry.setQualityTarget(target)}
          >
            Balanced keeps today's order. Private keeps the prompt on this PC.
          </ChoiceBlock>
          <ToggleRow
            label="Answer with multiple models and reconcile"
            on={brainState.settings.multiModel}
            onToggle={() => brainStore.toggleSetting("multiModel")}
          />
          <ChoiceBlock
            label="Multi strategy"
            value={registry.strategy}
            options={ROUTE_STRATEGIES.map((id) => ({ id, label: ROUTE_STRATEGY_LABELS[id] }))}
            onChange={(strategy) => modelRegistry.setStrategy(strategy)}
          >
            Auto keeps one answer, and a second-opinion run stays parallel until you pick another
            shape. {ROUTE_STRATEGY_HINTS[registry.strategy]}
          </ChoiceBlock>
          <ChoiceBlock
            label="Free API connections"
            value={registry.policy}
            options={[
              { id: "free-only", label: "Free only" },
              { id: "free-preferred", label: "Free preferred" },
              { id: "allow-paid", label: "Allow paid" },
              { id: "paid-only", label: "Paid only" },
            ]}
            onChange={(policy) => modelRegistry.setPolicy(policy)}
          >
            {registry.models.filter((m) => m.eligible).length} of {registry.models.length} detected
            models are eligible under this policy. Paid models stay blocked unless “Allow paid” or
            “Paid only” is selected. “Paid only” never uses free or local models.
          </ChoiceBlock>
        </div>
      </HudPanel>
    </>
  );
}
