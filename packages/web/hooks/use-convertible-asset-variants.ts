import {
  type AssetVariant,
  filterConvertibleAssetVariants,
  getAlloyContractAddresses,
} from "@osmosis-labs/server";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useTRPC } from "~/utils/trpc";

/**
 * The connected wallet's variants that convert 1:1 into an active alloy. The
 * portfolio supplies the candidates; transmuter statuses are a separate,
 * longer-lived query, so they never hold up the portfolio and rows that
 * remount (virtualized tables) don't refetch either.
 *
 * `assetVariants` stays undefined until both have loaded. A failed status
 * lookup comes back inactive from the server, so its variants are dropped
 * rather than offered.
 */
export function useConvertibleAssetVariants({
  address,
  enabled = true,
  areStatusesEnabled = true,
  staleTime = 30_000,
  refetchOnWindowFocus = false,
}: {
  address: string | undefined;
  enabled?: boolean;
  /** Lets an always-mounted consumer skip the status lookup while hidden;
   *  it then reads whatever another consumer has cached. */
  areStatusesEnabled?: boolean;
  /** For the portfolio query; the status query keeps its own minute. */
  staleTime?: number;
  refetchOnWindowFocus?: boolean;
}) {
  const api = useTRPC();
  const portfolioQuery = useQuery(
    api.local.portfolio.getPortfolioAssets.queryOptions(
      { address: address ?? "" },
      { enabled: enabled && Boolean(address), staleTime, refetchOnWindowFocus }
    )
  );
  const candidates = portfolioQuery.data?.assetVariantCandidates;

  const contractAddresses = useMemo(
    () => getAlloyContractAddresses(candidates ?? []),
    [candidates]
  );
  const statusQuery = useQuery(
    api.local.portfolio.getAlloyStatuses.queryOptions(
      { contractAddresses },
      {
        enabled: enabled && areStatusesEnabled && contractAddresses.length > 0,
        // A failed lookup comes back inactive, so it must be refetchable: once
        // a minute old, a refocus or remount refreshes it (the server caches
        // failures for 30s, so this can't hammer a struggling node).
        staleTime: 60_000,
        // Converting the last of one alloy's variants changes the key; keep the
        // previous statuses meanwhile so rows don't drop to a skeleton.
        placeholderData: keepPreviousData,
      }
    )
  );

  const assetVariants = useMemo((): AssetVariant[] | undefined => {
    if (!candidates) return undefined;
    if (contractAddresses.length === 0) return [];
    // A failed (e.g. timed-out) refetch keeps the previous data around; fail
    // closed rather than filter with statuses that may no longer hold.
    if (statusQuery.isError) return [];
    if (!statusQuery.data) return undefined;
    return filterConvertibleAssetVariants(candidates, statusQuery.data);
  }, [candidates, contractAddresses, statusQuery.data, statusQuery.isError]);

  const needsStatuses = contractAddresses.length > 0;
  return {
    assetVariants,
    portfolioQuery,
    isLoading:
      portfolioQuery.isLoading || (needsStatuses && statusQuery.isLoading),
    isFetching:
      portfolioQuery.isFetching || (needsStatuses && statusQuery.isFetching),
    isError: portfolioQuery.isError || (needsStatuses && statusQuery.isError),
    error: portfolioQuery.error ?? (needsStatuses ? statusQuery.error : null),
  };
}
