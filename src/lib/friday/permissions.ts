/**
 * The permission guide, renderer side: reads what Windows says about each thing FRIDAY needs (electron/permission-guide.cjs),
 * opens the exact Settings page, re-checks, and remembers "Not now". FRIDAY never turns a permission on by itself.
 */
import { useCallback, useEffect, useState } from "react";
import { deferEffect } from "@/lib/friday/defer-effect";
import { desktopApi, isDesktopApp } from "@/lib/friday/desktop";

export type PermissionState = "on" | "off" | "unknown";

export type PermissionItem = {
  id: string;
  label: string;
  why: string;
  state: PermissionState;
  detail: string;
  hint: string;
  pageLabel: string;
  canOpen: boolean;
  notNow: boolean;
  /** Graphics only: the adapter FRIDAY uses, whether it is in use, and the owner's button for a real problem. */
  adapter?: string;
  inUse?: boolean;
  action?: "" | "use-fast-card" | "retry-gpu";
};

export type PermissionList = {
  platform: string;
  checkedAt: number;
  /** Kept in the main process, so clearing the browser cache never brings the first-run popup back. */
  firstRunSeen?: boolean;
  items: PermissionItem[];
};

/** One extra Windows check (electron/windows-permissions.cjs): read only, with the Settings page that fixes it. */
export type WindowsCheck = {
  id: string;
  feature: string;
  state: PermissionState;
  found: string;
  fix: string;
  settingsId: string;
  canOpen: boolean;
};

type Bridge = {
  permissionsReport?: (options?: { refresh?: boolean }) => Promise<{ rows: WindowsCheck[] }>;
  permissionsOpenPage?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  permissionsList?: () => Promise<PermissionList>;
  permissionsNeeds?: (id: string) => Promise<PermissionItem | null>;
  permissionsOpen?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  permissionsNotNow?: (id: string) => Promise<{ ok: boolean }>;
  permissionsClearNotNow?: (id: string) => Promise<{ ok: boolean }>;
  permissionsFirstRunDone?: () => Promise<{ ok: boolean }>;
  gpuUseFastCard?: () => Promise<{ ok: boolean; message?: string }>;
  retryGpu?: () => Promise<{ ok: boolean }>;
};

const bridge = () => desktopApi() as unknown as Bridge | undefined;

/** True when a state needs the owner (off) and the owner has not postponed it. */
export const needsAttention = (item: PermissionItem) => item.state === "off" && !item.notNow;

export type PermissionStatus = "loading" | "ready" | "error" | "no-desktop";

/** The list with its loading, error and no-desktop (browser preview) states, and a re-check. */
export function usePermissions() {
  const [list, setList] = useState<PermissionList | null>(null);
  const [status, setStatus] = useState<PermissionStatus>(isDesktopApp() ? "loading" : "no-desktop");
  const [error, setError] = useState("");

  /** Reads the list again and gives it back; null when Windows did not answer. */
  const load = useCallback(async (): Promise<PermissionList | null> => {
    const api = bridge();
    if (!api?.permissionsList) {
      setStatus("no-desktop");
      return null;
    }
    setStatus((current) => (current === "ready" ? current : "loading"));
    try {
      const read = await api.permissionsList();
      setList(read);
      setError("");
      setStatus("ready");
      return read;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setStatus("error");
      return null;
    }
  }, []);

  useEffect(() => {
    const cancel = deferEffect(() => void load());
    // Returning from the Settings app is the moment the answer changes: read again when this window is focused.
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      cancel();
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  const open = useCallback(async (id: string) => bridge()?.permissionsOpen?.(id), []);
  const notNow = useCallback(
    async (id: string) => {
      await bridge()?.permissionsNotNow?.(id);
      await load();
    },
    [load],
  );
  const askAgain = useCallback(
    async (id: string) => {
      await bridge()?.permissionsClearNotNow?.(id);
      await load();
    },
    [load],
  );
  const firstRunDone = useCallback(async () => {
    await bridge()?.permissionsFirstRunDone?.();
  }, []);
  /** The owner's buttons on the graphics row: the Windows preference is written only here, and only when pressed. */
  const act = useCallback(
    async (action: "use-fast-card" | "retry-gpu") => {
      if (action === "use-fast-card") await bridge()?.gpuUseFastCard?.();
      else await bridge()?.retryGpu?.();
      await load();
    },
    [load],
  );
  return { list, status, error, reload: load, open, notNow, askAgain, firstRunDone, act };
}

/** One item for a feature that needs it now (a postponed answer does not hide it): null while unknown or when it is on. */
export function usePermissionNeed(id: string) {
  const [item, setItem] = useState<PermissionItem | null>(null);
  const read = useCallback(async () => {
    try {
      setItem((await bridge()?.permissionsNeeds?.(id)) ?? null);
    } catch {
      setItem(null);
    }
  }, [id]);
  useEffect(() => {
    const cancel = deferEffect(() => void read());
    window.addEventListener("focus", read);
    return () => {
      cancel();
      window.removeEventListener("focus", read);
    };
  }, [read]);
  const open = useCallback(async () => bridge()?.permissionsOpen?.(id), [id]);
  return { item, recheck: read, open };
}

/** The extra Windows checks that are off (long paths, OneDrive, startup approval ...), read after the first paint. Failure is silent: the main list still shows. */
export function useWindowsChecks() {
  const [rows, setRows] = useState<WindowsCheck[]>([]);
  const read = useCallback(async (refresh = false) => {
    try {
      const found = await bridge()?.permissionsReport?.({ refresh });
      setRows((found?.rows ?? []).filter((row) => row.state === "off"));
    } catch {
      setRows([]);
    }
  }, []);
  useEffect(() => deferEffect(() => void read()), [read]);
  const open = useCallback(async (id: string) => bridge()?.permissionsOpenPage?.(id), []);
  return { rows, recheck: () => read(true), open };
}
