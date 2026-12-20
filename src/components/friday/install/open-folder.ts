import { toast } from "sonner";
import { desktopApi, toolsReveal } from "@/lib/friday/desktop";

/**
 * "Open folder" on an Install Manager row. Main opens the folder its own last scan found for the package (never a path
 * the page sends) and refuses outside the known homes; the browser preview has no folder to open, so the control is off
 * there and says why.
 */
export function openFolderState(path: string): { enabled: boolean; title: string } {
  if (!desktopApi()?.toolsReveal)
    return { enabled: false, title: "Open folder works in the desktop app" };
  if (!path) return { enabled: false, title: "Scan this PC first: no install folder is known yet" };
  return { enabled: true, title: `Open ${path}` };
}

/** Ask main to open the package's folder, and say plainly when it would not. */
export async function openPackageFolder(pkg: string): Promise<boolean> {
  const answer = await toolsReveal(pkg);
  if (answer.ok) {
    toast(`Opened ${answer.path}`);
    return true;
  }
  toast.error(`Could not open the folder of ${pkg}`, { description: answer.error });
  return false;
}
