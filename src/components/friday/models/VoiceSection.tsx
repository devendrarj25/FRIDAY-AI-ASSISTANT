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

/** Voice: what hears, thinks and speaks, then the ears, the voices, the language packs, and the cloud lanes and helpers. */
export function VoiceSection() {
  return (
    <SectionBody
      section="voice"
      blocks={{
        pipeline: <VoicePipeline />,
        packs: <VoicePacksCard />,
        ears: <VoiceEars />,
        voices: <VoiceVoices />,
        "voice-jobs-ears": <VoiceJobs section="ears" />,
        "voice-jobs-voices": <VoiceJobs section="voices" />,
        lanes: <CloudVoiceLanes />,
        wake: <WakeWordSpeaker />,
        helpers: <HelperEngines />,
        stack: <VoiceStackLive />,
      }}
    />
  );
}
