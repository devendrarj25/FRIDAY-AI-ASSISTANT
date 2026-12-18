import { VoicePacksCard } from "@/components/friday/VoicePacksCard";
import { CloudVoiceLanes } from "./CloudVoiceLanes";
import { HelperEngines } from "./HelperEngines";
import { SectionBody } from "./SectionBody";
import { VoiceEars } from "./VoiceEars";
import { VoiceJobs } from "./VoiceJobs";
import { VoicePipeline } from "./VoicePipeline";
import { VoiceStackLive } from "./VoiceStackLive";
import { VoiceVoices } from "./VoiceVoices";
import { WakeWordSpeaker } from "./WakeWordSpeaker";

/** Voice: the ear, brain and voice pipeline, language packs, ears and voices (Daily), then the voice settings (Manage). */
export function VoiceSection() {
  return (
    <SectionBody
      section="voice"
      blocks={{
        pipeline: <VoicePipeline />,
        packs: <VoicePacksCard />,
        ears: <VoiceEars />,
        voices: <VoiceVoices />,
        "voice-jobs": <VoiceJobs />,
        lanes: <CloudVoiceLanes />,
        wake: <WakeWordSpeaker />,
        helpers: <HelperEngines />,
        stack: <VoiceStackLive />,
      }}
    />
  );
}
