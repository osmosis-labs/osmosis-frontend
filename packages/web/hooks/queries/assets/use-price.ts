import { useQuery } from "@tanstack/react-query";

import { useTRPC } from "~/utils/trpc";

export function usePrice(
  currency?: { coinMinimalDenom: string },
  options?: {
    retry?: boolean;
  }
) {
  const api = useTRPC();
  const { data: price, ...otherUtils } = useQuery(
    api.edge.assets.getAssetPrice.queryOptions(
      {
        coinMinimalDenom: currency?.coinMinimalDenom ?? "",
      },
      {
        enabled:
          !!currency?.coinMinimalDenom &&
          !currency.coinMinimalDenom.startsWith("gamm"),
        // Keep the last price after unmount so remounts render it right away
        // and refresh in the background once it is stale.
        gcTime: 1000 * 60, // 1 minute
        staleTime: 1000 * 3, // 3 second
        ...options,
      }
    )
  );

  return {
    price,
    ...otherUtils,
  };
}
