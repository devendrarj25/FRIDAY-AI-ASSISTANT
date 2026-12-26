/** The filter and the open part of a list of FRIDAY's parts, kept in the address of the page that shows it. */
import { useCallback } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { NavPath } from "@/lib/friday/navigation";
import { PART_STATUSES, type PartStatus } from "@/lib/friday/status-sections";
import type { PartsAddress } from "./PartsList";

type Address = {
  path: NavPath;
  parse: (raw: Record<string, unknown>) => {
    status?: string | undefined;
    item?: string | undefined;
    group?: string | undefined;
  };
};

export function usePartsAddress(
  address: Address,
  /** Where on the page the list stands. */
  home: Record<string, string>,
): [at: PartsAddress, go: (to: PartsAddress) => void] {
  const navigate = useNavigate();
  const link = address.parse(
    (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>,
  );
  const place = JSON.stringify(home);
  const go = useCallback(
    (to: PartsAddress) =>
      void navigate({
        to: address.path,
        search: address.parse({ ...(JSON.parse(place) as object), ...to }) as never,
        resetScroll: false,
      }),
    [navigate, address, place],
  );
  const status = PART_STATUSES.find((key) => key === link.status) as PartStatus | undefined;
  return [{ status, group: link.group, item: link.item }, go];
}
