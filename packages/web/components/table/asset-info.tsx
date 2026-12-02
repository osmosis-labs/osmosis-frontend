import { type Search } from "@osmosis-labs/server";
import { type SortDirection } from "@osmosis-labs/utils";
import { keepPreviousData } from "@tanstack/react-query";
import {
  CellContext,
  createColumnHelper,
  ExpandedState,
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import classNames from "classnames";
import Link from "next/link";
import { useRouter } from "next/router";
import {
  FunctionComponent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useMount } from "react-use";

import { Icon } from "~/components/assets";
import { HighlightsCategories } from "~/components/assets/highlights-categories";
import { AssetCell } from "~/components/table/cells/asset";
import {
  Breakpoint,
  useDimension,
  useTranslation,
  useUserWatchlist,
  useWindowSize,
} from "~/hooks";
import { useConst } from "~/hooks/use-const";
import { useShowPreviewAssets } from "~/hooks/use-show-preview-assets";
import { useWallet } from "~/hooks/use-wallet";
import { ActivateUnverifiedTokenConfirmation } from "~/modals";
import { useUserSettingsStore } from "~/stores/user-settings-store";
import { theme } from "~/tailwind.config";
import { formatPretty } from "~/utils/formatter";
import { api, RouterInputs, RouterOutputs } from "~/utils/trpc";

import { AssetCategoriesSelectors } from "../assets/categories";
import { HistoricalPriceSparkline, PriceChange } from "../assets/price";
import { SubscriptDecimal } from "../chart";
import { NoSearchResultsSplash, SearchBox } from "../input";
import { Spinner } from "../loaders/spinner";
import { Button } from "../ui/button";
import { SortHeader } from "./headers/sort";

type AssetRow =
  RouterOutputs["edge"]["assets"]["getMarketAssets"]["items"][number];
type SortKey =
  | NonNullable<
      RouterInputs["edge"]["assets"]["getMarketAssets"]["sort"]
    >["keyPath"]
  | undefined;

/** Category that lists only the assets the connected wallet holds. Synthesized
 *  on the client from the wallet's balances, not an assetlist category. */
const MY_ASSETS_CATEGORY = "myAssets";

/** Query filters that depend only on which category is selected.
 *
 *  Top Gainers needs the market-quality gates because a shallow-pool price blip
 *  otherwise fabricates a fake gainer. New only needs variant exclusion: it is
 *  date-ordered, so a liquidity floor would hide legitimately new small
 *  listings, but a newly listed alloy constituent should not appear next to the
 *  alloy it backs. My assets drops the liquidity floor so a long-tail holding
 *  still gets a row. */
export function getCategoryFilters(selectedCategory: string | undefined): {
  excludeVariants: boolean;
  excludeStablecoins: boolean;
  minLiquidity?: number;
  minVolume24h?: number;
  maxPriceChange24h?: number;
} {
  const isTopGainers = selectedCategory === "topGainers";

  return {
    excludeVariants: isTopGainers || selectedCategory === "new",
    excludeStablecoins: isTopGainers,
    minLiquidity: isTopGainers
      ? 5000
      : selectedCategory === MY_ASSETS_CATEGORY
        ? 0
        : undefined,
    minVolume24h: isTopGainers ? 1000 : undefined,
    maxPriceChange24h: isTopGainers ? 1000 : undefined,
  };
}

export const AssetsInfoTable: FunctionComponent<{
  /** Height of elements above the table in the window. Nav bar is already included. */
  tableTopPadding?: number;
}> = ({ tableTopPadding = 0 }) => {
  const showUnverifiedAssets = useUserSettingsStore(
    (state) => state.showUnverifiedAssets
  );
  const setShowUnverifiedAssets = useUserSettingsStore(
    (state) => state.setShowUnverifiedAssets
  );
  const { width, isMobile } = useWindowSize();
  const router = useRouter();
  const { t } = useTranslation();

  // category
  const [selectedCategory, setCategory] = useState<string | undefined>();
  const selectCategory = useCallback(
    (category: string) => {
      setCategory(category);
      router.push(
        {
          pathname: router.pathname,
          query: { ...router.query, category },
        },
        undefined,
        { shallow: true }
      );
    },
    [router]
  );
  const unselectCategory = useCallback(() => {
    setCategory(undefined);
    const { category, ...query } = router.query;
    router.push(
      {
        pathname: router.pathname,
        query,
      },
      undefined,
      { shallow: true }
    );
  }, [router]);
  const onSelectTopGainers = useCallback(() => {
    selectCategory("topGainers");
  }, [selectCategory]);
  // my assets needs a wallet: without an address (disconnected, or still
  // reconnecting) the page shows the normal view instead
  const { address } = useWallet();
  const activeCategory =
    selectedCategory === MY_ASSETS_CATEGORY && !address
      ? undefined
      : selectedCategory;
  const categories = useMemo(
    () =>
      activeCategory &&
      activeCategory !== "topGainers" &&
      activeCategory !== MY_ASSETS_CATEGORY
        ? [activeCategory]
        : undefined,
    [activeCategory]
  );
  const categoryFilters = useMemo(
    () => getCategoryFilters(activeCategory),
    [activeCategory]
  );

  useMount(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const category = urlParams.get("category");
    if (category) {
      setCategory(category);
    }
  });

  // search
  const [searchQuery, setSearchQuery] = useState<Search | undefined>();
  const onSearchInput = useCallback((input: string) => {
    setSearchQuery(input ? { query: input } : undefined);
  }, []);

  // sorting
  const [sortKey_, setSortKey_] = useState<SortKey>(undefined);
  const sortKey = useMemo(() => {
    // handle topGainers category on client, but other categories can still sort
    if (selectedCategory === "topGainers") return "priceChange24h";
    else return sortKey_;
  }, [selectedCategory, sortKey_]);
  const [sortDirection_, setSortDirection] = useState<SortDirection>("desc");
  const sortDirection = useMemo(() => {
    // handle topGainers category on client, but other categories can still sort
    if (selectedCategory === "topGainers") return "desc";
    else return sortDirection_;
  }, [selectedCategory, sortDirection_]);
  const setSortKey = useCallback((key: SortKey | undefined) => {
    setSortKey_(key);
  }, []);
  const sort = useMemo(
    () =>
      // disable sorting while searching on client to remove sort UI while searching
      !Boolean(searchQuery) && sortKey
        ? {
            keyPath: sortKey,
            direction: sortDirection,
          }
        : undefined,
    [searchQuery, sortKey, sortDirection]
  );

  // unverified assets (value is retrieved from the store above)
  const [verifyAsset, setVerifiedAsset] = useState<{
    coinDenom: string;
    coinImageUrl?: string;
  } | null>(null);

  const { showPreviewAssets: includePreview } = useShowPreviewAssets();

  const { watchListDenoms, toggleWatchAssetDenom } = useUserWatchlist();

  // my assets: the wallet's held denoms, fetched only once the chip is selected
  const isMyAssets = activeCategory === MY_ASSETS_CATEGORY;
  const { data: userBalances, isPending: isBalancesPending } =
    api.local.balances.getUserBalances.useQuery(
      { bech32Address: address ?? "" },
      { enabled: isMyAssets }
    );
  const heldBalances = useMemo(
    () =>
      userBalances?.filter(
        ({ denom, coin }) =>
          !denom.startsWith("gamm") && coin?.toDec().isPositive()
      ),
    [userBalances]
  );
  const leadingCategories = useMemo(
    () => (address ? [MY_ASSETS_CATEGORY] : undefined),
    [address]
  );
  const myAssetsDenoms = useMemo(
    () => heldBalances?.map(({ denom }) => denom),
    [heldBalances]
  );
  // the market query is held until the balances arrive; a failed balance
  // query ends in an empty table rather than an endless spinner
  const isAwaitingBalances = isMyAssets && isBalancesPending;

  // Query
  const {
    data: assetPagesData,
    hasNextPage,
    isLoading,
    error,
    isFetching,
    isPlaceholderData,
    isFetchingNextPage,
    fetchNextPage,
  } = api.edge.assets.getMarketAssets.useInfiniteQuery(
    {
      limit: 50,
      search: searchQuery,
      onlyVerified:
        selectedCategory === "topGainers"
          ? true
          : // the user's own holdings are listed whether verified or not
            !isMyAssets && showUnverifiedAssets === false && !searchQuery,
      includePreview,
      sort,
      watchListDenoms,
      categories,
      ...categoryFilters,
      // [] until the balances arrive: a key no other list shares, so a cached
      // list (such as the same search without the chip) never shows here
      denoms: isMyAssets ? (myAssetsDenoms ?? []) : undefined,
      // variants fold under their canonical asset; search results and
      // my assets (what the wallet actually holds) stay flat
      groupVariants: !searchQuery && !isMyAssets,
      minLiquidity:
        categoryFilters.minLiquidity ?? (searchQuery ? 0 : undefined),
    },
    {
      // wait for the balances, or my assets would briefly list every asset
      enabled: !isMyAssets || !!myAssetsDenoms,
      getNextPageParam: (lastPage) => lastPage.nextCursor,
      initialCursor: 0,
      // Don't carry rows over from a query that failed: during an outage they'd show
      // last-known prices while the new filters load. My assets never shows another
      // list's (or another wallet's) rows, so it shows the spinner instead.
      placeholderData: (previousData, previousQuery) =>
        isMyAssets || previousQuery?.state.status === "error"
          ? undefined
          : keepPreviousData(previousData),
      // A failing server times out after about 12 s; one retry is enough.
      retry: 1,

      // expensive query
      trpc: {
        context: {
          skipBatch: true,
        },
      },
    }
  );
  // The server reports a market data outage with its own code. Other errors (such as a
  // failed next page) keep the rows already loaded.
  const isMarketDataUnavailable = error?.data?.code === "SERVICE_UNAVAILABLE";
  const assetsData = useMemo(() => {
    // Rows kept from an earlier load (including the persisted cache) would show
    // last-known prices.
    if (isMarketDataUnavailable) return [];
    const assets = assetPagesData?.pages.flatMap((page) => page?.items) ?? [];
    if (selectedCategory === "topGainers") {
      // The server sort keeps rows with an unknown 24h change (last); they are not
      // gainers, so leave them out rather than show blank change cells.
      return assets
        .filter((asset) => asset.priceChange24h !== undefined)
        .slice(undefined, 10);
    }
    return assets;
  }, [isMarketDataUnavailable, selectedCategory, assetPagesData]);
  const clientCategoryImageSamples = useMemo((): Record<string, string[]> => {
    const topGainers =
      selectedCategory === "topGainers"
        ? assetsData
            .filter((asset) => asset.isVerified)
            .slice(undefined, 3)
            .map((asset) => asset.coinImageUrl)
            .filter((url): url is string => !!url)
        : [];
    if (!address) return { topGainers };
    // variants can share an icon; the images are keyed by url
    const myAssets = [
      ...new Set(
        (heldBalances ?? [])
          .map(({ coin }) => coin?.currency.coinImageUrl)
          .filter((url): url is string => !!url)
      ),
    ].slice(undefined, 3);
    return { topGainers, [MY_ASSETS_CATEGORY]: myAssets };
  }, [assetsData, selectedCategory, heldBalances, address]);
  const noSearchResults = Boolean(searchQuery) && !assetsData.length;

  // Define columns
  const columns = useMemo(() => {
    const columnHelper = createColumnHelper<AssetRow>();
    return [
      columnHelper.accessor((row) => row, {
        id: "asset",
        header: t("assets.table.asset"),
        cell: ({ row }) => {
          const { original } = row;
          return (
            <div className={classNames(row.depth > 0 && "pl-10 md:pl-4")}>
              <AssetCell
                {...original}
                warnUnverified={showUnverifiedAssets && !original.isVerified}
                isInUserWatchlist={watchListDenoms.includes(original.coinDenom)}
                onClickWatchlist={() =>
                  toggleWatchAssetDenom(original.coinDenom)
                }
                denomAccessory={
                  row.getCanExpand() && (
                    <button
                      type="button"
                      aria-expanded={row.getIsExpanded()}
                      aria-label={t("assets.table.showVariants")}
                      className="-m-1 flex flex-shrink-0 items-center rounded-full p-1 text-osmoverse-400 transition-colors hover:text-osmoverse-100"
                      onClick={(e) => {
                        // the row is a link to the asset page
                        e.preventDefault();
                        e.stopPropagation();
                        row.toggleExpanded();
                      }}
                    >
                      <Icon
                        id="chevron-down"
                        className={classNames(
                          "h-4 w-4 transition-transform",
                          row.getIsExpanded() && "rotate-180"
                        )}
                      />
                    </button>
                  )
                }
              />
            </div>
          );
        },
      }),
      columnHelper.accessor((row) => row, {
        id: "price",
        header: () => (
          <SortHeader
            label={t("assets.table.price")}
            sortKey="currentPrice"
            currentSortKey={sortKey}
            currentDirection={sortDirection}
            setSortDirection={setSortDirection}
            setSortKey={setSortKey}
          />
        ),
        cell: ({
          row: {
            original: { currentPrice },
          },
        }) =>
          currentPrice && (
            <div>
              {currentPrice.symbol}
              <SubscriptDecimal decimal={currentPrice.toDec()} />
            </div>
          ),
      }),
      columnHelper.accessor((row) => row, {
        id: "priceChange1h",
        header: () => (
          <SortHeader
            label="1h"
            sortKey="priceChange1h"
            currentSortKey={sortKey}
            currentDirection={sortDirection}
            setSortDirection={setSortDirection}
            setSortKey={setSortKey}
          />
        ),
        cell: ({
          row: {
            original: { priceChange1h },
          },
        }) =>
          priceChange1h && (
            <PriceChange
              className="h-fit justify-end"
              priceChange={priceChange1h}
            />
          ),
      }),
      columnHelper.accessor((row) => row, {
        id: "priceChange24h",
        header: () => (
          <SortHeader
            label="24h"
            sortKey="priceChange24h"
            currentSortKey={sortKey}
            currentDirection={sortDirection}
            setSortDirection={setSortDirection}
            setSortKey={setSortKey}
          />
        ),
        cell: ({
          row: {
            original: { priceChange24h },
          },
        }) =>
          priceChange24h && (
            <PriceChange
              className="h-fit justify-end"
              priceChange={priceChange24h}
            />
          ),
      }),
      columnHelper.accessor((row) => row, {
        id: "priceChange7d",
        header: () => (
          <SortHeader
            label="7d"
            sortKey="priceChange7d"
            currentSortKey={sortKey}
            currentDirection={sortDirection}
            setSortDirection={setSortDirection}
            setSortKey={setSortKey}
          />
        ),
        cell: ({
          row: {
            original: { priceChange7d },
          },
        }) =>
          priceChange7d && (
            <PriceChange
              className="h-fit justify-end"
              priceChange={priceChange7d}
            />
          ),
      }),
      columnHelper.accessor(
        (row) => (row.volume24h ? formatPretty(row.volume24h) : "-"),
        {
          id: "volume24h",
          header: () => (
            <SortHeader
              label={t("assets.table.volume24h")}
              sortKey="volume24h"
              currentSortKey={sortKey}
              currentDirection={sortDirection}
              setSortDirection={setSortDirection}
              setSortKey={setSortKey}
            />
          ),
        }
      ),
      columnHelper.accessor(
        (row) => (row.marketCap ? formatPretty(row.marketCap) : "-"),
        {
          id: "marketCap",
          header: () => (
            <SortHeader
              label={t("assets.table.marketCap")}
              sortKey="marketCap"
              currentSortKey={sortKey}
              currentDirection={sortDirection}
              setSortDirection={setSortDirection}
              setSortKey={setSortKey}
            />
          ),
        }
      ),
      columnHelper.accessor((row) => row, {
        id: "assetActions",
        header: t("assets.table.lastWeek"),
        cell: ({ row: { original } }) => (
          <AssetActionsCell
            {...original}
            showUnverifiedAssetsSetting={showUnverifiedAssets}
            confirmUnverifiedAsset={setVerifiedAsset}
          />
        ),
      }),
    ];
  }, [
    sortKey,
    sortDirection,
    showUnverifiedAssets,
    watchListDenoms,
    toggleWatchAssetDenom,
    setSortKey,
    t,
  ]);

  /** Columns collapsed for screen size responsiveness. */
  const collapsedColumns = useMemo(() => {
    const collapsedColIds: string[] = [];
    if (width < Breakpoint.xxl) collapsedColIds.push("priceChange7d");
    if (width < Breakpoint.xlhalf) collapsedColIds.push("priceChange1h");
    if (width < Breakpoint.xl) collapsedColIds.push("marketCap");
    if (width < Breakpoint.xlg) collapsedColIds.push("priceChart");
    if (width < Breakpoint.lg) collapsedColIds.push("priceChange24h");
    if (width < Breakpoint.md) collapsedColIds.push("assetActions");
    if (width < Breakpoint.sm) collapsedColIds.push("volume24h");
    return columns.filter(({ id }) => id && !collapsedColIds.includes(id));
  }, [columns, width]);

  // Variant groups start collapsed. Rows are keyed by denom so an expanded group
  // stays expanded when pages load or the sort changes.
  const [expanded, setExpanded] = useState<ExpandedState>({});

  // eslint-disable-next-line hooks-compat/incompatible-library -- TanStack Table v8 is not compiler-compatible; the compiler skips this component, which is the intended behavior.
  const table = useReactTable({
    data: assetsData,
    columns: collapsedColumns,
    manualSorting: true,
    manualFiltering: true,
    manualPagination: true,
    enableFilters: false,
    getRowId: (row) => row.coinMinimalDenom,
    getSubRows: (row) => row.variants as AssetRow[],
    state: { expanded },
    onExpandedChange: setExpanded,
    getCoreRowModel: getCoreRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
  });

  // Virtualization is used to render only the visible rows
  // and save on performance and memory.
  // As the user scrolls, invisible rows are removed from the DOM.
  // collect height of elements above table to inform virtualizer
  const [highlightsRef, { height: highlightsHeight }] =
    useDimension<HTMLDivElement>();
  const [categoriesRef, { height: categoriesHeight }] =
    useDimension<HTMLDivElement>();
  const [searchRef, { height: searchBoxHeight }] =
    useDimension<HTMLInputElement>();

  const totalTopOffset =
    highlightsHeight + categoriesHeight + searchBoxHeight + tableTopPadding;
  const navBarOffset = Number(
    isMobile
      ? theme.extend.height["navbar-mobile"].replace("px", "")
      : theme.extend.height.navbar.replace("px", "")
  );
  const topOffset = navBarOffset + totalTopOffset;
  const rowHeightEstimate = 80;
  const { rows } = table.getRowModel();
  const rowVirtualizer = useWindowVirtualizer({
    count: rows.length,
    estimateSize: () => rowHeightEstimate,
    paddingStart: topOffset,
    overscan: 5,
  });
  const virtualRows = rowVirtualizer.getVirtualItems();
  // These values are used to create dummy rows that fill the space above and below the table
  // that isn't visible. In place of the actual row elements.
  const paddingTop = virtualRows.length > 0 ? virtualRows?.[0]?.start || 0 : 0;
  const paddingBottom =
    virtualRows.length > 0
      ? rowVirtualizer.getTotalSize() -
        (virtualRows?.[virtualRows.length - 1]?.end || 0)
      : 0;

  // pagination
  // Compare against the flattened row count: with variant groups expanded,
  // `row.index` is a row's position among its siblings, not in `rows`.
  const lastRowIndex = rows.length - 1;
  const lastVirtualRow = virtualRows[virtualRows.length - 1];
  const canLoadMore = !isLoading && !isFetchingNextPage && hasNextPage;
  useEffect(() => {
    if (
      lastRowIndex >= 0 &&
      lastVirtualRow &&
      lastVirtualRow.index === lastRowIndex &&
      canLoadMore
    )
      fetchNextPage();
  }, [lastRowIndex, lastVirtualRow, canLoadMore, fetchNextPage]);

  return (
    <div className="w-full">
      <ActivateUnverifiedTokenConfirmation
        {...verifyAsset}
        isOpen={Boolean(verifyAsset)}
        onConfirm={() => {
          if (!verifyAsset) return;
          setShowUnverifiedAssets(true);
        }}
        onRequestClose={() => {
          setVerifiedAsset(null);
        }}
      />
      <section ref={highlightsRef} className="mb-4">
        <HighlightsCategories
          className="lg:-mx-4 lg:px-4"
          isCategorySelected={!!activeCategory}
          onSelectAllTopGainers={onSelectTopGainers}
        />
      </section>
      <section ref={categoriesRef} className="mb-4">
        <AssetCategoriesSelectors
          selectedCategory={selectedCategory}
          hiddenCategories={useConst(["new", "topGainers"])}
          leadingCategories={leadingCategories}
          onSelectCategory={selectCategory}
          unselectCategory={unselectCategory}
          clientCategoryImageSamples={clientCategoryImageSamples}
        />
      </section>
      <SearchBox
        ref={searchRef}
        className="my-4 !w-[33.25rem] xl:!w-96 md:!w-full"
        currentValue={searchQuery?.query ?? ""}
        onInput={onSearchInput}
        placeholder={t("assets.table.search")}
        debounce={500}
      />
      <table
        className={classNames(
          "mt-3",
          isPlaceholderData &&
            isFetching &&
            "animate-[deepPulse_2s_ease-in-out_infinite] cursor-progress"
        )}
      >
        <thead className="sm:hidden">
          {table.getHeaderGroups().map((headerGroup) => (
            <tr key={headerGroup.id}>
              {headerGroup.headers.map((header, index) => (
                <th
                  className={classNames(
                    // apply to all columns
                    "sm:w-fit",
                    {
                      // defines column widths after first column
                      "w-28": index !== 0,
                    }
                  )}
                  key={header.id}
                  colSpan={header.colSpan}
                >
                  {header.isPlaceholder
                    ? null
                    : flexRender(
                        header.column.columnDef.header,
                        header.getContext()
                      )}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody>
          {paddingTop > 0 && paddingTop - topOffset > 0 && (
            // Once scrolled, this spacer is the table's first row, so it carries
            // the same column widths as the body rows.
            <tr>
              {collapsedColumns.map((_, index) => (
                <td
                  key={index}
                  className={classNames(index !== 0 && "w-28")}
                  style={{ height: paddingTop - topOffset }}
                />
              ))}
            </tr>
          )}
          {(isLoading || isAwaitingBalances) && (
            <tr>
              <td className="!text-center" colSpan={collapsedColumns.length}>
                <Spinner />
              </td>
            </tr>
          )}
          {virtualRows.map((virtualRow) => {
            const row = rows[virtualRow.index];
            const { coinMinimalDenom, isVerified } = row.original;
            const unverified = !isVerified && !showUnverifiedAssets;

            return (
              <tr
                className="group transition-colors duration-200 ease-in-out hover:cursor-pointer hover:bg-osmoverse-850"
                key={row.id}
                onClick={() => {
                  router.push(`/assets/${coinMinimalDenom}`);
                }}
              >
                {row.getVisibleCells().map((cell, index, cells) => (
                  <td
                    className={classNames(
                      "transition-colors duration-200 ease-in-out",
                      {
                        // Same widths as the header cells. The header is hidden on
                        // small screens, and the fixed table layout then takes column
                        // widths from this row, so without them the columns split
                        // evenly and the asset name is cut short.
                        "w-28": index !== 0,
                        // unverified assets: opaque except for last cell with asset actions
                        "opacity-40": unverified && index !== cells.length - 1,
                      }
                    )}
                    key={cell.id}
                  >
                    <Link
                      href={`/assets/${coinMinimalDenom}`}
                      onClick={(e) => {
                        e.stopPropagation();
                      }}
                      passHref
                    >
                      {flexRender(
                        cell.column.columnDef.cell,
                        cell.getContext()
                      )}
                    </Link>
                  </td>
                ))}
              </tr>
            );
          })}
          {isFetchingNextPage && (
            <tr>
              <td className="!text-center" colSpan={collapsedColumns.length}>
                <Spinner />
              </td>
            </tr>
          )}
          {paddingBottom > 0 && (
            <tr>
              <td style={{ height: paddingBottom - topOffset }} />
            </tr>
          )}
        </tbody>
      </table>
      {isMarketDataUnavailable && (
        <p className="body2 py-8 text-center text-osmoverse-300">
          {t("assets.table.marketDataUnavailable")}
        </p>
      )}
      {!isMarketDataUnavailable && noSearchResults && searchQuery?.query && (
        <NoSearchResultsSplash
          className="mx-auto w-fit py-8"
          query={searchQuery.query}
        />
      )}
    </div>
  );
};

// table cells

type AssetCellComponent<TProps = {}> = FunctionComponent<
  CellContext<AssetRow, AssetRow>["row"]["original"] & TProps
>;

const AssetActionsCell: AssetCellComponent<{
  showUnverifiedAssetsSetting?: boolean;
  confirmUnverifiedAsset: (asset: {
    coinDenom: string;
    coinImageUrl?: string;
  }) => void;
}> = ({
  coinDenom,
  coinMinimalDenom,
  coinImageUrl,
  isVerified,
  showUnverifiedAssetsSetting,
  confirmUnverifiedAsset,
}) => {
  const { t } = useTranslation();

  const needsActivation = !isVerified && !showUnverifiedAssetsSetting;

  return (
    <div className="flex items-center gap-2 text-wosmongton-200">
      {needsActivation ? (
        <Button
          variant="ghost"
          className="flex gap-2 text-wosmongton-200 hover:text-rust-200"
          onClick={(e) => {
            e.preventDefault();

            confirmUnverifiedAsset({ coinDenom, coinImageUrl });
          }}
        >
          {t("assets.table.activate")}
        </Button>
      ) : (
        <HistoricalPriceSparkline
          coinMinimalDenom={coinMinimalDenom}
          timeFrame="1W"
        />
      )}
    </div>
  );
};
