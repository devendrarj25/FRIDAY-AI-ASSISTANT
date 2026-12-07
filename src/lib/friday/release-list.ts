/**
 * The Releases list model: its state shape, the pure helpers that filter and merge pages, and the hook that reads the
 * list from GitHub page by page. Split from the view so the view file exports components only.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { deferEffect } from "@/lib/friday/defer-effect";
import { githubListReleases, type ReleaseRow } from "@/lib/friday/github-updates";

export type ReleaseFilter = "all" | "stable" | "test";

export type ReleaseListState = {
  /** loading = nothing to show yet; error and offline keep any releases that were already read. */
  status: "loading" | "ready" | "error" | "offline" | "unavailable";
  releases: ReleaseRow[];
  error: string | null;
  rateLimited: boolean;
  /** Main said another page exists on GitHub (never guessed from the page size). */
  hasMore: boolean;
  /** How many of the newest releases are shown; Load more widens it, then reads the next page. */
  visible: number;
  page: number;
  /** A refresh or the next page is on its way; what is on screen stays. */
  refreshing: boolean;
};

export const PER_PAGE = 20;

export const INITIAL_RELEASES: ReleaseListState = {
  status: "loading",
  releases: [],
  error: null,
  rateLimited: false,
  hasMore: false,
  visible: 20,
  page: 0,
  refreshing: false,
};

/** What the last download of one file ended in. */
export type AssetResult = {
  verified: boolean;
  path?: string | undefined;
  error?: string | undefined;
};

export const assetKey = (tag: string, name: string) => `${tag}/${name}`;

export const isTestRelease = (release: Pick<ReleaseRow, "channel" | "prerelease">) =>
  release.channel === "test" || release.prerelease;

export const filterReleases = (releases: ReleaseRow[], filter: ReleaseFilter): ReleaseRow[] =>
  filter === "all"
    ? releases
    : releases.filter((release) => isTestRelease(release) === (filter === "test"));

/** Merge one page into the list: newest first, no tag twice. */
export function mergeReleases(
  current: ReleaseRow[],
  page: ReleaseRow[],
  append: boolean,
): ReleaseRow[] {
  const base = append ? current : [];
  const seen = new Set(base.map((release) => release.tag));
  return [...base, ...page.filter((release) => !seen.has(release.tag))];
}

/** Read the list, page by page. A newer request wins; what is on screen stays while it reloads. */
export function useReleaseList(desktop: boolean) {
  const [state, setState] = useState<ReleaseListState>(
    desktop ? INITIAL_RELEASES : { ...INITIAL_RELEASES, status: "ready" },
  );
  const seq = useRef(0);

  const load = useCallback(async (append = false, from = 0) => {
    const id = ++seq.current;
    const page = append ? from + 1 : 1;
    setState((current) => ({ ...current, refreshing: true }));
    let result;
    try {
      result = await githubListReleases({ page, perPage: PER_PAGE });
    } catch (error) {
      result = { ok: false, error: String((error as Error)?.message || error) };
    }
    if (id !== seq.current) return;
    setState((current) => {
      if (result.unavailable) {
        return {
          ...current,
          status: "unavailable",
          error: result.error ?? null,
          refreshing: false,
        };
      }
      if (!result.ok) {
        return {
          ...current,
          status: result.offline ? "offline" : current.releases.length ? "ready" : "error",
          error: result.error || "The release list could not be read.",
          rateLimited: Boolean(result.rateLimited),
          refreshing: false,
        };
      }
      const rows = result.releases ?? [];
      return {
        status: "ready",
        releases: mergeReleases(current.releases, rows, append),
        error: null,
        rateLimited: false,
        hasMore: result.hasMore === true,
        visible: append ? current.visible + PER_PAGE : Math.max(current.visible, PER_PAGE),
        page,
        refreshing: false,
      };
    });
  }, []);

  useEffect(
    () =>
      deferEffect(() => {
        if (desktop) void load(false);
      }),
    [desktop, load],
  );
  return {
    state,
    reload: () => load(false),
    loadMore: () =>
      state.releases.length > state.visible
        ? setState((current) => ({ ...current, visible: current.visible + PER_PAGE }))
        : load(true, state.page),
  };
}
