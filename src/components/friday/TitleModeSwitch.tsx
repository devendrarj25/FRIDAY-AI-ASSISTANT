import { ModeSwitchView } from "@/components/friday/mode-switch-view";
import { assistantLive } from "@/lib/friday/assistant-live";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";

/** The Manual / Auto switch wired to the voice engine. Loaded lazily by the title strip. */
export default function TitleModeSwitch() {
  const strip = useAssistantSlice((state) =>
    [state.mode, state.error ?? "", state.status, state.heard, state.listening ? "1" : "0"].join(
      "\u001f",
    ),
  );
  const [modeName, error, status, heard, listeningFlag] = strip.split("\u001f");
  return (
    <ModeSwitchView
      auto={modeName === "auto"}
      listening={listeningFlag === "1"}
      error={error ?? ""}
      status={status ?? ""}
      heard={heard ?? ""}
      onToggle={() => void assistantLive.ready().then((session) => session.toggle())}
    />
  );
}
