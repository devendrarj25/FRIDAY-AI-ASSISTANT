/** The open section of a page, kept in its address (`?section=`): a link opens it and Back returns to the one before. */
import { useCallback } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { PageLink, SectionAddress } from "./section-link";

export function usePageSection<S extends string>(
  address: SectionAddress<S>,
): [section: S, setSection: (next: S) => void] {
  const navigate = useNavigate();
  const raw = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>;
  const section = address.parse(raw).section ?? address.defaultSection;
  const setSection = useCallback(
    (next: S) =>
      void navigate({
        to: address.path,
        // The rest of the address belongs to the section that was open (an item, a filter), so it goes with it.
        search: address.link({ section: next }).search as never,
        resetScroll: false,
      }),
    [navigate, address],
  );
  return [section, setSection];
}

/** The whole address of a page (its section, the open item, the filter), and how to go to another one on the same page. */
export function usePageLink<S extends string, T extends string>(
  address: SectionAddress<S, T>,
): [link: PageLink<S, T>, go: (to: PageLink<S, T>) => void] {
  const navigate = useNavigate();
  const raw = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>;
  const go = useCallback(
    (to: PageLink<S, T>) =>
      void navigate({
        to: address.path,
        search: address.link(to).search as never,
        resetScroll: false,
      }),
    [navigate, address],
  );
  return [address.parse(raw), go];
}
