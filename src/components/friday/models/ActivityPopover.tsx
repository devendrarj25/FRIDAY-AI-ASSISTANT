import { ActivityLog } from "./blocks/ActivityLog";
import { TransferQueue } from "./blocks/TransferQueue";
import { ManageGroup } from "./ManageGroup";
import { useModelsPage } from "./use-models-page";

/**
 * Transfers and the model activity log. Until the strip's Activity chip anchors them as a popover,
 * the transfer queue shows while a download runs and the log is one closed accordion under the strip.
 * Opening /models?open=activity opens it.
 */
export function ActivityPopover() {
  const { isOpenById, setBlockOpen } = useModelsPage();
  return (
    <div className="space-y-3">
      <TransferQueue />
      <ManageGroup
        id="activity"
        title="Model activity log"
        summary="Checks, loads, downloads and tests"
        open={isOpenById("activity")}
        onOpenChange={(open) => setBlockOpen("activity", open)}
      >
        <ActivityLog />
      </ManageGroup>
    </div>
  );
}
