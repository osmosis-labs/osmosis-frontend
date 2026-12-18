import { MaybeUserAssetCoin, Orderbook } from "@osmosis-labs/server";
import { prepareMultiExecuteContractMsg } from "@osmosis-labs/tx";
import type { CoinPrimitive } from "@osmosis-labs/types";
import { MinimalAsset } from "@osmosis-labs/types";
import { Dec } from "@osmosis-labs/unit";
import { getAssetFromAssetList, type SortDirection } from "@osmosis-labs/utils";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { ClientAssetLists as AssetLists } from "~/config/generated/client-asset-lists";
import { useClosedOrdersStore } from "~/hooks/limit-orders/use-closed-orders";
import { useFeatureFlags } from "~/hooks/use-feature-flags";
import { useSwapAsset } from "~/hooks/use-swap";
import { useWallet } from "~/hooks/use-wallet";
import { useTRPC } from "~/utils/trpc";

/**
 * Retrieves all available orderbooks for the current chain.
 * Fetch is asynchronous so a loading state is returned.
 * @returns A state including an orderbooks array and a loading boolean.
 */
const useOrderbooks = (): {
  orderbooks: Orderbook[];
  isLoading: boolean;
} => {
  const api = useTRPC();
  const { data: orderbooks, isLoading } = useQuery(
    api.edge.orderbooks.getPools.queryOptions()
  );

  return { orderbooks: orderbooks ?? [], isLoading };
};

/**
 * Retrieves all available base and quote denoms for the current chain.
 * Fetch is asynchronous so a loading state is returned.
 * @returns A state including an array of selectable base denom strings, selectable base denom assets, selectable quote assets organised by base assets in the form of an object and a loading boolean.
 */
export const useOrderbookSelectableDenoms = () => {
  const api = useTRPC();
  const { orderbooks, isLoading } = useOrderbooks();

  const { data: selectableAssetPages } = useInfiniteQuery(
    api.edge.assets.getUserAssets.infiniteQueryOptions(
      {},
      {
        enabled: true,
        getNextPageParam: (lastPage: any) => lastPage.nextCursor,
        initialCursor: 0,
      }
    )
  );

  // Determine selectable base denoms from orderbooks in the form of denom strings
  const selectableBaseDenoms = useMemo(() => {
    const selectableDenoms = orderbooks.map((orderbook) => orderbook.baseDenom);
    return Array.from(new Set(selectableDenoms));
  }, [orderbooks]);
  // Map selectable asset pages to array of assets
  const selectableAssets = useMemo(() => {
    return selectableAssetPages?.pages.flatMap((page) => page.items) ?? [];
  }, [selectableAssetPages]);

  // Map selectable base asset denoms to asset objects
  const selectableBaseAssets = useMemo(
    () =>
      selectableBaseDenoms
        .map((denom) => {
          const existingAsset = selectableAssets.find(
            (asset) => asset.coinMinimalDenom === denom
          );
          if (existingAsset) {
            return existingAsset;
          }
          const asset = getAssetFromAssetList({
            coinMinimalDenom: denom,
            assetLists: AssetLists,
          });

          if (!asset) return;

          return asset;
        })
        .filter(Boolean) as (MinimalAsset & MaybeUserAssetCoin)[],
    [selectableBaseDenoms, selectableAssets]
  );
  // Create mapping between base denom strings and a string of selectable quote asset denom strings
  const selectableQuoteDenoms = useMemo(() => {
    const quoteDenoms: Record<string, (MinimalAsset & MaybeUserAssetCoin)[]> =
      {};
    selectableBaseAssets.forEach((asset) => {
      quoteDenoms[asset.coinMinimalDenom] = orderbooks
        .filter((orderbook) => {
          return orderbook.baseDenom === asset.coinMinimalDenom;
        })
        .map((orderbook) => {
          const { quoteDenom } = orderbook;

          const existingAsset = selectableAssets.find(
            (asset) => asset.coinMinimalDenom === quoteDenom
          );

          if (existingAsset) {
            return existingAsset;
          }

          const asset = getAssetFromAssetList({
            coinMinimalDenom: quoteDenom,
            assetLists: AssetLists,
          });
          if (!asset) return;

          return { ...asset, amount: undefined, usdValue: undefined };
        })
        .filter(Boolean)
        .sort((a, b) =>
          (a?.amount?.toDec() ?? new Dec(0)).gt(
            b?.amount?.toDec() ?? new Dec(0)
          )
            ? 1
            : -1
        ) as (MinimalAsset & MaybeUserAssetCoin)[];
    });
    return quoteDenoms;
  }, [selectableBaseAssets, orderbooks, selectableAssets]);

  return {
    selectableBaseDenoms,
    selectableQuoteDenoms,
    selectableBaseAssets,
    isLoading,
  };
};

/**
 * Retrieves a single orderbook by base and quote denom.
 * @param denoms An object including both the base and quote denom
 * @returns A state including info about the current orderbook and any orders the user may have on the orderbook
 */
/**
 * The orderbook whose base and quote are exactly these minimal denoms.
 * Symbols are never compared: two assets can share a symbol, and callers
 * resolve a symbol from the URL to its denom before looking up a book.
 */
export function findOrderbookByDenoms<
  T extends { baseDenom: string; quoteDenom: string },
>(
  orderbooks: T[],
  baseCoinMinimalDenom: string | undefined,
  quoteCoinMinimalDenom: string | undefined
): T | undefined {
  if (!baseCoinMinimalDenom || !quoteCoinMinimalDenom) return undefined;
  return orderbooks.find(
    (orderbook) =>
      orderbook.baseDenom === baseCoinMinimalDenom &&
      orderbook.quoteDenom === quoteCoinMinimalDenom
  );
}

export const useOrderbook = ({
  baseDenom,
  quoteDenom,
}: {
  baseDenom: string;
  quoteDenom: string;
}) => {
  const api = useTRPC();
  const { address } = useWallet();
  const { orderbooks, isLoading: isOrderbookLoading } = useOrderbooks();
  const { data: selectableAssetPages } = useInfiniteQuery(
    api.edge.assets.getUserAssets.infiniteQueryOptions(
      {
        userOsmoAddress: address,
        includePreview: false,
        limit: 50, // items per page
      },
      {
        enabled: true,
        getNextPageParam: (lastPage) => lastPage.nextCursor,
        initialCursor: 0,

        // avoid blocking
        trpc: {
          context: {
            skipBatch: true,
          },
        },
      }
    )
  );

  const selectableAssets = useMemo(
    () =>
      true
        ? (selectableAssetPages?.pages.flatMap(({ items }) => items) ?? [])
        : [],
    [selectableAssetPages?.pages]
  );
  const { asset: baseAsset } = useSwapAsset({
    minDenomOrSymbol: baseDenom,
    existingAssets: selectableAssets,
  });
  const { asset: quoteAsset } = useSwapAsset({
    minDenomOrSymbol: quoteDenom,
    existingAssets: selectableAssets,
  });

  const orderbook = useMemo(
    () =>
      findOrderbookByDenoms(
        orderbooks,
        baseAsset?.coinMinimalDenom,
        quoteAsset?.coinMinimalDenom
      ),
    [orderbooks, baseAsset, quoteAsset]
  );
  const {
    makerFee,
    isLoading: isMakerFeeLoading,
    error: makerFeeError,
  } = useMakerFee({
    orderbookAddress: orderbook?.contractAddress ?? "",
  });

  const error = useMemo(() => {
    if (
      !isOrderbookLoading &&
      (!orderbook || !orderbook!.poolId || orderbook!.poolId === "")
    ) {
      return "errors.noOrderbook";
    }

    if (makerFeeError) {
      return makerFeeError?.message;
    }
  }, [orderbook, makerFeeError, isOrderbookLoading]);

  return {
    orderbook,
    poolId: orderbook?.poolId ?? "",
    contractAddress: orderbook?.contractAddress ?? "",
    makerFee,
    isMakerFeeLoading,
    isOrderbookLoading,
    error,
  };
};

/**
 * Hook to fetch the maker fee for a given orderbook.
 *
 * Queries the maker fee using the orderbook's address.
 * If the data is still loading, it returns a default value of Dec(0) for the maker fee.
 * Once the data is loaded, it returns the actual maker fee if available, or Dec(0) if not.
 * @param {string} orderbookAddress - The contract address of the orderbook.
 * @returns {Object} An object containing the maker fee and the loading state.
 */
const useMakerFee = ({ orderbookAddress }: { orderbookAddress: string }) => {
  const api = useTRPC();
  const {
    data: makerFeeData,
    isLoading,
    error,
  } = useQuery(
    api.edge.orderbooks.getMakerFee.queryOptions(
      {
        osmoAddress: orderbookAddress,
      },
      {
        enabled: !!orderbookAddress,
      }
    )
  );

  const makerFee = useMemo(() => {
    if (isLoading) return new Dec(0);
    return makerFeeData?.makerFee ?? new Dec(0);
  }, [isLoading, makerFeeData]);

  return {
    makerFee,
    isLoading,
    error,
  };
};

export type OrderSortKey = "placedAt" | "lastActivity";

/**
 * Queries for all active orders for a given user.
 * Swaps between using SQS passthrough and a direct node query based on feature flag.
 */
const useOrdersQuery = ({
  userAddress,
  pageSize = 10,
  refetchInterval = 10000,
  filter,
  sort,
}: {
  userAddress: string;
  pageSize?: number;
  refetchInterval?: number;
  filter?: "active" | "filled" | "historical" | "open";
  /** Sorts within each status group, across all pages. */
  sort?: { keyPath: OrderSortKey; direction: SortDirection };
}) => {
  const api = useTRPC();
  const { sqsActiveOrders } = useFeatureFlags();
  const { orderbooks } = useOrderbooks();
  const addresses = orderbooks.map(({ contractAddress }) => contractAddress);
  const {
    data: sqsOrders,
    isLoading: isSQSOrdersLoading,
    isError: isSQSOrdersError,
    fetchNextPage: fetchSQSOrdersNextPage,
    isFetching: isSQSOrdersFetching,
    isFetchingNextPage: isSQSOrdersFetchingNextPage,
    hasNextPage: hasSQSOrdersNextPage,
    refetch: refetchSQSOrders,
    isRefetching: isSQSOrdersRefetching,
  } = useInfiniteQuery(
    api.local.orderbooks.getAllOrdersSQS.infiniteQueryOptions(
      {
        userOsmoAddress: userAddress,
        limit: pageSize,
        filter,
        sort,
      },
      {
        getNextPageParam: (lastPage) => lastPage.nextCursor,
        initialCursor: 0,
        refetchInterval,
        gcTime: refetchInterval,
        staleTime: refetchInterval,
        enabled: !!userAddress && addresses.length > 0 && sqsActiveOrders,
        refetchOnMount: true,
        trpc: {
          abortOnUnmount: true,
          context: {
            skipBatch: true,
          },
        },
      }
    )
  );

  const {
    data: nodeOrders,
    isLoading: isNodeOrdersLoading,
    isError: isNodeOrdersError,
    fetchNextPage: fetchNodeOrdersNextPage,
    isFetching: isNodeOrdersFetching,
    isFetchingNextPage: isNodeOrdersFetchingNextPage,
    hasNextPage: hasNodeOrdersNextPage,
    refetch: refetchNodeOrders,
    isRefetching: isNodeOrdersRefetching,
  } = useInfiniteQuery(
    api.edge.orderbooks.getAllOrders.infiniteQueryOptions(
      {
        userOsmoAddress: userAddress,
        limit: pageSize,
        sort,
      },
      {
        getNextPageParam: (lastPage) => lastPage.nextCursor,
        initialCursor: 0,
        refetchInterval,
        gcTime: refetchInterval,
        staleTime: refetchInterval,
        enabled: !!userAddress && addresses.length > 0 && !sqsActiveOrders,
        refetchOnMount: true,
        trpc: {
          abortOnUnmount: true,
          context: {
            skipBatch: true,
          },
        },
      }
    )
  );

  const orders = sqsActiveOrders ? sqsOrders : nodeOrders;

  return {
    data: orders,
    /** True when the closed orders couldn't be loaded, so the list holds only open orders. */
    historyUnavailable:
      orders?.pages.some((page) => page.historyUnavailable) ?? false,
    isLoading: sqsActiveOrders ? isSQSOrdersLoading : isNodeOrdersLoading,
    isError: sqsActiveOrders ? isSQSOrdersError : isNodeOrdersError,
    fetchNextPage: sqsActiveOrders
      ? fetchSQSOrdersNextPage
      : fetchNodeOrdersNextPage,
    isFetching: sqsActiveOrders ? isSQSOrdersFetching : isNodeOrdersFetching,
    isFetchingNextPage: sqsActiveOrders
      ? isSQSOrdersFetchingNextPage
      : isNodeOrdersFetchingNextPage,
    hasNextPage: sqsActiveOrders ? hasSQSOrdersNextPage : hasNodeOrdersNextPage,
    refetch: sqsActiveOrders ? refetchSQSOrders : refetchNodeOrders,
    isRefetching: sqsActiveOrders
      ? isSQSOrdersRefetching
      : isNodeOrdersRefetching,
  };
};

export const useOrderbookOrders = ({
  userAddress,
  pageSize = 10,
  refetchInterval = 10000,
  filter,
  sort,
}: {
  userAddress: string;
  pageSize?: number;
  refetchInterval?: number;
  filter?: "active" | "filled" | "historical" | "open";
  sort?: { keyPath: OrderSortKey; direction: SortDirection };
}) => {
  const {
    data: orders,
    historyUnavailable,
    isLoading,
    isError,
    fetchNextPage,
    isFetching,
    isFetchingNextPage,
    hasNextPage,
    refetch,
    isRefetching,
  } = useOrdersQuery({ userAddress, pageSize, refetchInterval, filter, sort });

  const allOrders = useMemo(() => {
    return orders?.pages.flatMap((page) => page.items) ?? [];
  }, [orders]);

  const refetchOrders = useCallback(async () => {
    if (isRefetching) return;
    await refetch();
  }, [refetch, isRefetching]);

  return {
    orders: allOrders,
    /** Count of loaded pages; advances only on a successful fetch, so callers can key a fresh pagination observer per page. */
    pagesLoaded: orders?.pages.length ?? 0,
    /** True when the closed orders couldn't be loaded, so `orders` holds only open orders. */
    historyUnavailable,
    isLoading,
    /** True when the orders couldn't be loaded, so an empty list is unknown, not "no orders". */
    isError,
    fetchNextPage,
    isFetching,
    isFetchingNextPage,
    hasNextPage,
    refetch: refetchOrders,
    isRefetching,
  };
};

/** Delays (ms) after a confirmed order at which the user's orders refetch.
 *  SQS has the order about a block after it lands, so the first refetch waits
 *  a second; the later ones cover a slower SQS. */
const ORDER_REFETCH_DELAYS_MS = [1000, 2000, 4000];

/**
 * Refetches the user's orders wherever a list of them is mounted, so a new
 * order shows up without waiting for the next poll. SQS ingests the block a
 * moment after the tx confirms, so a single immediate refetch usually comes
 * back without the order; the later refetches pick it up.
 */
export const useInvalidateOrderbookOrders = () => {
  const api = useTRPC();
  const queryClient = useQueryClient();
  return useCallback(() => {
    for (const delay of ORDER_REFETCH_DELAYS_MS) {
      setTimeout(() => {
        queryClient.invalidateQueries(
          api.local.orderbooks.getAllOrdersSQS.pathFilter()
        );
        queryClient.invalidateQueries(
          api.edge.orderbooks.getAllOrders.pathFilter()
        );
      }, delay);
    }
  }, [api, queryClient]);
};

/**
 * Queries for all claimable orders for a given user.
 * Swaps between using SQS passthrough and a direct node query based on feature flag.
 * NOTE: CAN BE REMOVED WHEN SQSORDERS FEATURE FLAG IS REMOVED
 */
const useClaimableOrdersQuery = ({
  userAddress,
  disabled = false,
  refetchInterval = 5000,
}: {
  userAddress: string;
  disabled?: boolean;
  refetchInterval?: number;
}) => {
  const api = useTRPC();
  const { orderbooks } = useOrderbooks();
  const { sqsActiveOrders } = useFeatureFlags();
  const addresses = orderbooks.map(({ contractAddress }) => contractAddress);
  const { data: claimableOrders, isLoading } = useInfiniteQuery(
    api.local.orderbooks.getAllOrdersSQS.infiniteQueryOptions(
      {
        userOsmoAddress: userAddress,
        filter: "filled",
        limit: 100,
      },
      {
        getNextPageParam: (lastPage) => lastPage.nextCursor,
        initialCursor: 0,
        refetchInterval,
        enabled:
          !!userAddress && addresses.length > 0 && !disabled && sqsActiveOrders,
        refetchOnMount: true,
        trpc: {
          abortOnUnmount: true,
          context: {
            skipBatch: true,
          },
        },
      }
    )
  );

  const { data: nodeClaimableOrders, isLoading: nodeIsLoading } = useQuery(
    api.edge.orderbooks.getClaimableOrders.queryOptions(
      {
        userOsmoAddress: userAddress,
      },
      {
        enabled:
          !!userAddress &&
          addresses.length > 0 &&
          !disabled &&
          !sqsActiveOrders,
        refetchOnMount: true,
        trpc: {
          abortOnUnmount: true,
          context: {
            skipBatch: true,
          },
        },
      }
    )
  );

  const orders = useMemo(() => {
    if (!sqsActiveOrders) return nodeClaimableOrders;
    return claimableOrders?.pages?.flatMap((page) => page.items) ?? [];
  }, [claimableOrders?.pages, nodeClaimableOrders, sqsActiveOrders]);

  return {
    data: orders,
    isLoading: sqsActiveOrders ? isLoading : nodeIsLoading,
  };
};

export const useOrderbookClaimableOrders = ({
  userAddress,
  disabled = false,
  refetchInterval = 5000,
  orderbookAddress,
  orderDirection,
  baseSymbol,
  assetDenom,
}: {
  userAddress: string;
  disabled?: boolean;
  refetchInterval?: number;
  /** Limits claiming to one orderbook, e.g. on that pool's own page. */
  orderbookAddress?: string;
  /** Limits claiming to one side, e.g. when the Buy/Sell filter is set. */
  orderDirection?: "bid" | "ask";
  /** Limits claiming to orders whose base asset symbol matches the typed filter. */
  baseSymbol?: string;
  /** Limits claiming to orders with this exact coinMinimalDenom on base or quote, for the asset deep link. */
  assetDenom?: string;
}) => {
  const { orderbooks } = useOrderbooks();
  const { wallet: account, signAndBroadcast, transactionContext } = useWallet();
  const markClosed = useClosedOrdersStore((s) => s.markClosed);
  const addresses = orderbooks
    .map(({ contractAddress }) => contractAddress)
    .filter((address) => !orderbookAddress || address === orderbookAddress);
  const { data: orders, isLoading } = useClaimableOrdersQuery({
    userAddress,
    disabled,
    refetchInterval,
  });

  // Claim only the orders in scope: one book when `orderbookAddress` is set, one
  // side when `orderDirection` is set, the typed base symbol when `baseSymbol`
  // is set, or the exact base-or-quote denom when `assetDenom` is set (the asset
  // deep link). The count and the batch both follow, so Claim All matches the
  // visible list.
  //
  // Known limit: on the SQS path, `useClaimableOrdersQuery` loads only the first
  // page of 100 filled orders and does not paginate, so these scopes narrow that
  // first page, not the full claimable set. A wallet with more than 100 filled
  // claimable orders could see a scoped Claim All miss orders past the first
  // page. This predates the asset filter (the direction scope already shares it);
  // the real fix is paging the claimable query or scoping it server-side, tracked
  // separately.
  const query = baseSymbol?.trim().toLowerCase();
  const scopedOrders = useMemo(
    () =>
      (orders ?? []).filter(
        (o) =>
          (!orderbookAddress || o.orderbookAddress === orderbookAddress) &&
          (!orderDirection || o.order_direction === orderDirection) &&
          (!query || !!o.baseAsset?.symbol?.toLowerCase().includes(query)) &&
          (!assetDenom ||
            o.baseAsset?.coinMinimalDenom === assetDenom ||
            o.quoteAsset?.coinMinimalDenom === assetDenom)
      ),
    [orders, orderbookAddress, orderDirection, query, assetDenom]
  );

  const claimAllOrders = useCallback(async () => {
    if (!account || scopedOrders.length === 0) return;
    const msgs = addresses
      .map((contractAddress) => {
        const ordersForAddress = scopedOrders.filter(
          (o) => o.orderbookAddress === contractAddress
        );
        if (ordersForAddress.length === 0) return;

        const msg = {
          batch_claim: {
            orders: ordersForAddress.map((o) => [o.tick_id, o.order_id]),
          },
        };
        return {
          contractAddress,
          msg,
          funds: [],
        };
      })
      .filter(Boolean) as {
      contractAddress: string;
      msg: object;
      funds: CoinPrimitive[];
    }[];

    if (msgs.length > 0) {
      await prepareMultiExecuteContractMsg(
        transactionContext,
        "executeWasm",
        msgs
      ).then((prepared) => signAndBroadcast(...prepared));
      // A partly filled order stays open after its filled part is claimed;
      // only fully filled ones close.
      markClosed(
        scopedOrders.filter((o) => o.status === "filled"),
        "fullyClaimed"
      );
      // await refetch();
    }
  }, [
    account,
    scopedOrders,
    addresses,
    transactionContext,
    signAndBroadcast,
    markClosed,
  ]);

  return {
    orders: scopedOrders,
    count: scopedOrders.length,
    isLoading,
    claimAllOrders,
  };
};
