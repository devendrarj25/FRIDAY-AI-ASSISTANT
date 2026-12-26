/** The two "look again" buttons of Models: they do the engine's own read, wait for it, and say what it found. */
import { toast } from "sonner";
import { models as engine, type ModelsState } from "@/lib/friday/models-engine";

function until(done: (state: ModelsState) => boolean): Promise<ModelsState> {
  return new Promise((resolve) => {
    const check = () => {
      const state = engine.getSnapshot();
      if (!done(state)) return false;
      stop();
      resolve(state);
      return true;
    };
    let stop = () => {};
    if (!check()) stop = engine.subscribe(check);
  });
}

const some = (count: number, one: string, more: string) => `${count} ${count === 1 ? one : more}`;

/** Asks every engine and folder for its models again. */
export async function detectModels(): Promise<void> {
  engine.scan();
  const state = await until((now) => !now.scanning);
  const found = Object.values(state.installed).filter(Boolean).length;
  const online = Object.values(state.providerState).filter((one) => one.online).length;
  toast(
    `Looked again: ${some(found, "model", "models")} installed, voice models included, and ${some(online, "model service", "model services")} answering.`,
  );
}

/** Reads the processor, memory, graphics card and free disk again. */
export async function checkSystem(): Promise<void> {
  const before = engine.getSnapshot().system.probedAt;
  engine.probeSystem();
  const state = await until((now) => !now.probing);
  if (state.system.probedAt === before) {
    toast.error("This PC could not be read. The numbers are the ones from before.");
    return;
  }
  const { ramGb, gpu, diskFreeGb } = state.system;
  toast(`This PC was read again: ${ramGb} GB memory, ${gpu}, ${diskFreeGb} GB free disk.`);
}
