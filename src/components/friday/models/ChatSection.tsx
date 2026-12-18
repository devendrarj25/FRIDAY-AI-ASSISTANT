import { ModelsLivePanel } from "@/components/friday/ModelsLivePanel";
import { AnsweringChatNow } from "./AnsweringChatNow";
import { ChatModelsList } from "./ChatModelsList";
import { MultiModelMode } from "./blocks/MultiModelMode";
import { RoutingPlayground } from "./blocks/RoutingPlayground";
import { TaskRouting } from "./blocks/TaskRouting";
import { RoutingModes } from "./RoutingModes";
import { SectionBody } from "./SectionBody";

/** Chat: which model answers now and the models you can use (Daily), then how routing works (Manage). */
export function ChatSection() {
  return (
    <SectionBody
      section="chat"
      blocks={{
        now: <AnsweringChatNow />,
        usable: <ChatModelsList />,
        jobs: <TaskRouting />,
        modes: <RoutingModes />,
        multi: <MultiModelMode />,
        playground: <RoutingPlayground />,
        health: <ModelsLivePanel />,
      }}
    />
  );
}
