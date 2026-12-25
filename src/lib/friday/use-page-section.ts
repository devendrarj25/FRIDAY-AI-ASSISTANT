/** The open section of a page, kept in its address (`?section=`): a link opens it and Back returns to the one before. */
import { useCallback } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { SectionAddress } from "./section-link";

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
