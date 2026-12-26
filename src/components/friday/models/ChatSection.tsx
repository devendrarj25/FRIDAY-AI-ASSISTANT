import { RouterHealth } from "./RouterHealth";
import { AnsweringChatNow } from "./AnsweringChatNow";
import { ChatModelsList } from "./ChatModelsList";
import { MultiModelMode } from "./blocks/MultiModelMode";
import { RoutingPlayground } from "./blocks/RoutingPlayground";
import { TaskRouting } from "./blocks/TaskRouting";
import { RoutingModes } from "./RoutingModes";
import { SectionBody } from "./SectionBody";

/** Chat: which model answers now, the models you can use, and how routing works. */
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
        health: <RouterHealth />,
      }}
    />
  );
}
