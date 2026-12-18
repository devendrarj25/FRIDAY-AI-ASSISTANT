import { useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { FilterTabs, StatusPill } from "@/components/friday/ui";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import {
  earPickFor,
  earPickOptions,
  earPickPatch,
  LANG_NAME,
  recognitionKey,
  voicePickOptions,
  voicePickPatch,
  type PickOption,
  type VoiceFacts,
} from "@/lib/friday/models-voice";
import { speakingPickOf } from "@/components/friday/settings/voice-engines-model";
import { VOICE_LANGS, type VoiceLang } from "@/lib/friday/voice-engine/voice-engine-registry";
import type { SpeakingEngineId } from "@/lib/friday/tts-ladder";

const TONE = {
  ready: "accent",
  "needs-download": "muted",
  blocked: "warning",
  "not-wired": "muted",
} as const;

function OptionList({
  name,
  legend,
  value,
  options,
  onPick,
}: {
  name: string;
  legend: string;
  value: string;
  options: readonly PickOption[];
  onPick: (value: string) => void;
}) {
  return (
    <fieldset className="space-y-1">
      <legend className="sr-only">{legend}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className="flex cursor-pointer items-start gap-2 rounded-ctl px-1.5 py-1 hover:bg-muted/40"
        >
          <input
            type="radio"
            name={name}
            checked={value === option.value}
            onChange={() => onPick(option.value)}
            className="mt-0.5 size-4 cursor-pointer accent-[var(--color-primary)]"
          />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-1.5 text-sm">
              {option.label}
              <StatusPill label={option.stateLabel} tone={TONE[option.state]} />
            </span>
            {option.reason ? (
              <span className="block text-meta-sm text-muted-foreground">{option.reason}</span>
            ) : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * The popover both pickers share: a button that opens it, closed by Esc or a press outside. The button owns the toggle
 * (no trigger wrapper), and a press on it is not an "outside" press, so it never closes and reopens in one go.
 */
function PickShell({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <Button
          ref={button}
          size="sm"
          variant="outline"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-no-icon=""
          onClick={() => setOpen((now) => !now)}
        >
          {label}
        </Button>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        role="dialog"
        aria-label={label}
        className="max-h-[min(26rem,calc(100vh-8rem))] w-[22rem] max-w-[calc(100vw-2rem)] space-y-2 overflow-y-auto p-3"
        // The popover has no trigger of its own, so focus goes back to the button by hand.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          button.current?.focus();
        }}
        onInteractOutside={(event) => {
          const target = event.target as Node | null;
          if (target && button.current?.contains(target)) event.preventDefault();
        }}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

/**
 * Change ear: pin one ear for a language (the same manual pick as Settings > Voice > Engines). Automatic hands the
 * language back to FRIDAY. A pick that cannot listen yet still saves and the line under the card says what happens.
 */
export function ChangeEarPopover({
  facts,
  onChanged,
}: {
  facts: VoiceFacts;
  onChanged: () => void;
}) {
  const voice = usePreferences().voice;
  const key = recognitionKey(voice.recognitionLang);
  const [lang, setLang] = useState<VoiceLang>(key === "auto" ? "hinglish" : key);
  const name = useId();
  const options = earPickOptions(facts, lang);
  const value = earPickFor(voice, lang);
  return (
    <PickShell label="Change ear">
      <FilterTabs
        tabs={VOICE_LANGS.map((id) => ({ key: id, label: LANG_NAME[id] }))}
        value={lang}
        onChange={(next) => setLang(next as VoiceLang)}
      />
      <OptionList
        name={name}
        legend={`Ear for ${LANG_NAME[lang]}`}
        value={options.some((o) => o.value === value) ? value : "auto"}
        options={options}
        onPick={(pick) => {
          preferences.setVoice(earPickPatch(voice, pick, [lang]));
          onChanged();
        }}
      />
      <p className="text-meta-sm text-muted-foreground">
        Online ears are switched on under Listening mode and Cloud voice, never one by one.
      </p>
    </PickShell>
  );
}

/** Change voice: pin one speaking voice (the same manual pick as Settings > Voice > Engines). */
export function ChangeVoicePopover({
  facts,
  onChanged,
}: {
  facts: VoiceFacts;
  onChanged: () => void;
}) {
  const voice = usePreferences().voice;
  const name = useId();
  const options = voicePickOptions(facts);
  const value = speakingPickOf(voice);
  return (
    <PickShell label="Change voice">
      <OptionList
        name={name}
        legend="Voice"
        value={options.some((o) => o.value === value) ? value : "auto"}
        options={options}
        onPick={(pick) => {
          preferences.setVoice(voicePickPatch(voice, pick as SpeakingEngineId | "auto"));
          onChanged();
        }}
      />
      <p className="text-meta-sm text-muted-foreground">
        A hosted voice speaks only after you allow cloud voice, and never in privacy mode.
      </p>
    </PickShell>
  );
}
