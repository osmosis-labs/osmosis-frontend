import { Popover, PopoverButton, PopoverPanel } from "@headlessui/react";
import type { Search } from "@osmosis-labs/server";
import type { SortDirection } from "@osmosis-labs/utils";
import { keepPreviousData } from "@tanstack/react-query";
import {
  CellContext,
  createColumnHelper,
  flexRender,
  tableFeatures,
  useTable,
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

import { ATOM_BASE_DENOM } from "~/components/place-limit-tool/defaults";
import { PrivateText } from "~/components/privacy";
import { AssetCell } from "~/components/table/cells/asset";
import { Tooltip } from "~/components/tooltip";
import { SpriteIconId } from "~/config";
import {
  Breakpoint,
  MultiLanguageT,
  useFeatureFlags,
  useHideDustUserSetting,
  useTranslation,
  useUserWatchlist,
  useWalletSelect,
  useWindowSize,
} from "~/hooks";
import { useBridgeStore } from "~/hooks/bridge";
import { useConvertibleAssetVariants } from "~/hooks/use-convertible-asset-variants";
import { useShowPreviewAssets } from "~/hooks/use-show-preview-assets";
import { useWallet } from "~/hooks/use-wallet";
import {
  ActivateUnverifiedTokenConfirmation,
  ExternalLinkModal,
} from "~/modals";
import { useAssetVariantsModalStore } from "~/modals/variants-conversion";
import { useUserSettingsStore } from "~/stores/user-settings-store";
import { theme } from "~/tailwind.config";
import { formatPretty } from "~/utils/formatter";
import {
  depositHaltReasonKey,
  withdrawalHaltReasonKey,
} from "~/utils/halt-reasons";
import { api, RouterInputs, RouterOutputs } from "~/utils/trpc";

import { Icon } from "../assets";
import { PriceChange } from "../assets/price";
import { SubscriptDecimal } from "../chart";
import { NoSearchResultsSplash, SearchBox } from "../input";
import { Spinner } from "../loaders/spinner";
import { Button } from "../ui/button";
import { SortHeader } from "./headers/sort";

type AssetRow =
  RouterOutputs["edge"]["assets"]["getUserBridgeAssets"]["items"][number];
type SortKey = NonNullable<
  RouterInputs["edge"]["assets"]["getUserBridgeAssets"]["sort"]
>["keyPath"];

// Sorting, filtering and paging happen outside the table; it only lays out rows.
const assetBalancesTableFeatures = tableFeatures({});

export const PortfolioAssetBalancesTable: FunctionComponent<{
  tableTopPadding?: number;
  hideDust: boolean;
  setHideDust: (value: boolean) => void;
}> = ({ tableTopPadding = 0, hideDust, setHideDust }) => {
  // The compiler skipped this component under useReactTable (v8). Keep it
  // that way: the table instance is stable while its row model changes.
  "use no memo";
  const { watchListDenoms, toggleWatchAssetDenom } = useUserWatchlist();

  const showUnverifiedAssetsFromStore = useUserSettingsStore(
    (state) => state.showUnverifiedAssets
  );
  const setShowUnverifiedAssets = useUserSettingsStore(
    (state) => state.setShowUnverifiedAssets
  );
  const { address } = useWallet();
  const { isLoading: isLoadingWallet } = useWalletSelect();
  const { width, isMobile } = useWindowSize();
  const router = useRouter();
  const { t } = useTranslation();

  // #region search
  const [searchQuery, setSearchQuery] = useState<Search | undefined>();
  const onSearchInput = useCallback((input: string) => {
    setSearchQuery(input ? { query: input } : undefined);
  }, []);

  // #region sort
  const [sortKey, setSortKey_] = useState<SortKey>("usdValue");
  const setSortKey = useCallback((key: SortKey | undefined) => {
    if (key !== undefined) setSortKey_(key);
  }, []);
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const sort = useMemo(
    () =>
      // disable sorting while searching on client to remove sort UI while searching
      !Boolean(searchQuery)
        ? {
            keyPath: sortKey,
            direction: sortDirection,
          }
        : undefined,
    [searchQuery, sortKey, sortDirection]
  );

  // #region unverified assets
  const showUnverifiedAssets = showUnverifiedAssetsFromStore;
  const [verifyAsset, setVerifiedAsset] = useState<{
    coinDenom: string;
    coinImageUrl?: string;
  } | null>(null);

  const { showPreviewAssets } = useShowPreviewAssets();

  // external deposit withdraw transfer method
  const [externalUrl, setExternalUrl] = useState<string | null>(null);

  // #region query
  const {
    data: assetPagesData,
    hasNextPage,
    isLoading,
    isFetching,
    isPlaceholderData,
    isFetchingNextPage,
    fetchNextPage,
  } = api.edge.assets.getUserBridgeAssets.useInfiniteQuery(
    {
      userOsmoAddress: address,
      limit: 50,
      search: searchQuery,
      // ranks watchlisted assets up in search results
      watchListDenoms: searchQuery ? watchListDenoms : undefined,
      onlyVerified: !searchQuery && showUnverifiedAssets === false,
      includePreview: showPreviewAssets,
      sort,
    },
    {
      enabled: !isLoadingWallet && Boolean(address),
      getNextPageParam: (lastPage) => lastPage.nextCursor,
      initialCursor: 0,
      placeholderData: keepPreviousData,

      // expensive query
      trpc: {
        context: {
          skipBatch: true,
        },
      },
    }
  );

  const assetsData = useMemo(
    () => assetPagesData?.pages.flatMap((page) => page?.items) ?? [],
    [assetPagesData]
  );

  // #region dust filter
  const dustFilteredAssetsData = useHideDustUserSetting(
    assetsData,
    (item) => item.usdValue
  );

  const filteredAssetsData = useMemo(() => {
    // search results are already ranked (watchlist included) by the server
    if (searchQuery) return dustFilteredAssetsData;
    return dustFilteredAssetsData.sort((a, b) => {
      const aIsFavorite = watchListDenoms.includes(a.coinDenom);
      const bIsFavorite = watchListDenoms.includes(b.coinDenom);
      if (aIsFavorite && !bIsFavorite) return -1;
      if (!aIsFavorite && bIsFavorite) return 1;
      return 0;
    });
  }, [dustFilteredAssetsData, watchListDenoms, searchQuery]);

  const hiddenDustCount = assetsData.length - filteredAssetsData.length;

  const noSearchResults = Boolean(searchQuery) && !filteredAssetsData.length;

  // #region columns
  const columns = useMemo(() => {
    const columnHelper = createColumnHelper<
      typeof assetBalancesTableFeatures,
      AssetRow
    >();
    return columnHelper.columns([
      columnHelper.accessor((row) => row, {
        id: "asset",
        header: t("assets.table.asset"),
        cell: ({ row: { original: asset } }) => (
          <AssetCell
            {...asset}
            warnUnverified={showUnverifiedAssets && !asset.isVerified}
            isInUserWatchlist={watchListDenoms.includes(asset.coinDenom)}
            onClickWatchlist={() => toggleWatchAssetDenom(asset.coinDenom)}
          />
        ),
      }),
      columnHelper.accessor((row) => row, {
        id: "balance",
        header: () => (
          <SortHeader
            className="mr-auto ml-0"
            label={t("assets.table.balance")}
            sortKey="usdValue"
            currentSortKey={sortKey}
            currentDirection={sortDirection}
            setSortDirection={setSortDirection}
            setSortKey={setSortKey}
          />
        ),
        cell: (cell) => <BalanceCell {...cell.row.original} />,
      }),
      columnHelper.accessor((row) => row, {
        id: "price",
        header: () => (
          <SortHeader
            className="mr-auto ml-0"
            label={t("assets.table.price")}
            sortKey="priceChange24h"
            currentSortKey={sortKey}
            currentDirection={sortDirection}
            setSortDirection={setSortDirection}
            setSortKey={setSortKey}
          />
        ),
        cell: ({ row: { original: asset } }) => <PriceCell {...asset} />,
      }),
      columnHelper.accessor((row) => row, {
        id: "assetActions",
        header: "",
        cell: ({ row: { original: asset } }) => (
          <AssetActionsCell
            {...asset}
            showUnverifiedAssetsSetting={showUnverifiedAssets}
            confirmUnverifiedAsset={setVerifiedAsset}
          />
        ),
      }),
    ]);
  }, [
    sortKey,
    sortDirection,
    showUnverifiedAssets,
    setSortKey,
    t,
    watchListDenoms,
    toggleWatchAssetDenom,
  ]);

  // #region responsive columns
  const collapsedColumns = useMemo(() => {
    const collapsedColIds: string[] = [];
    if (width < Breakpoint.lg) {
      collapsedColIds.push("price");
      collapsedColIds.push("assetActions");
    }
    return columns.filter(({ id }) => id && !collapsedColIds.includes(id));
  }, [columns, width]);

  const table = useTable({
    features: assetBalancesTableFeatures,
    data: filteredAssetsData,
    columns: collapsedColumns,
  });

  // #region virtualization
  // Virtualization is used to render only the visible rows
  // and save on performance and memory.
  // As the user scrolls, invisible rows are removed from the DOM.
  const topOffset =
    Number(
      isMobile
        ? theme.extend.height["navbar-mobile"].replace("px", "")
        : theme.extend.height.navbar.replace("px", "")
    ) + tableTopPadding;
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

  // #region pagination
  const lastRow = rows[rows.length - 1];
  const lastVirtualRow = virtualRows[virtualRows.length - 1];
  const canLoadMore = !isLoading && !isFetchingNextPage && hasNextPage;
  useEffect(() => {
    if (
      lastRow &&
      lastVirtualRow &&
      lastRow.index === lastVirtualRow.index &&
      canLoadMore
    )
      fetchNextPage();
  }, [lastRow, lastVirtualRow, canLoadMore, fetchNextPage]);

  return (
    <div className="w-full">
      <ExternalLinkModal
        url={externalUrl ?? ""}
        isOpen={Boolean(externalUrl)}
        onRequestClose={() => setExternalUrl(null)}
        forceShowAgain
      />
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
      <SearchBox
        className="my-3 !w-[33.25rem] xl:!w-96 md:!w-full"
        currentValue={searchQuery?.query ?? ""}
        onInput={onSearchInput}
        placeholder={t("portfolio.searchBalances")}
        debounce={500}
      />
      <table
        className={classNames(
          isPlaceholderData &&
            isFetching &&
            "animate-[deepPulse_2s_ease-in-out_infinite] cursor-progress"
        )}
      >
        <thead className="sm:hidden">
          {table.getHeaderGroups().map((headerGroup) => (
            <tr key={headerGroup.id}>
              {headerGroup.headers.map((header, index, headers) => (
                <th
                  className={classNames(
                    {
                      "w-64": index === 0,
                      "flex-grow": index !== 0,
                    },
                    index === headers.length - 1 ? "text-right" : "text-left"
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
            <tr>
              <td style={{ height: paddingTop - topOffset }} />
            </tr>
          )}
          {isLoading && (
            <tr>
              <td className="!text-center" colSpan={collapsedColumns.length}>
                <Spinner />
              </td>
            </tr>
          )}
          {virtualRows.map((virtualRow) => {
            const pushUrl = rows?.[virtualRow.index]?.original?.coinMinimalDenom
              ? `/assets/${
                  rows?.[virtualRow.index]?.original?.coinMinimalDenom ?? ""
                }?ref=portfolio`
              : "/assets/?ref=portfolio";
            const unverified =
              !rows?.[virtualRow.index]?.original?.isVerified &&
              !showUnverifiedAssets;

            return (
              <tr
                className="group transition-colors duration-200 ease-in-out hover:cursor-pointer hover:bg-osmoverse-850/80"
                key={rows[virtualRow.index].id}
                onClick={() => router.push(pushUrl)}
              >
                {rows[virtualRow.index]
                  .getAllCells()
                  .map((cell, index, cells) => (
                    <td
                      className={classNames(
                        "transition-colors duration-200 ease-in-out",
                        {
                          // unverified assets: opaque except for last cell with asset actions
                          "opacity-40":
                            unverified && index !== cells.length - 1,
                        },
                        index === cells.length - 1 ? "text-right" : "text-left"
                      )}
                      key={cell.id}
                    >
                      <Link
                        href={pushUrl}
                        onClick={(e) => e.stopPropagation()}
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
      {assetsData.length > 0 && (
        <div className="flex items-center justify-end gap-4 py-2 px-4">
          <Button
            onClick={() => setHideDust(!hideDust)}
            className="gap-2 !border !border-osmoverse-700 !py-2 !px-4 !text-wosmongton-200"
            variant="outline"
            size="lg-full"
          >
            {hideDust
              ? t("portfolio.showHidden", {
                  hiddenDustCount: hiddenDustCount.toString(),
                })
              : t("portfolio.hideSmallBalances")}
            <Icon
              id="chevron-down"
              className={classNames("h-4 w-4 transition-transform", {
                "rotate-180": !hideDust,
              })}
            />
          </Button>
        </div>
      )}
      {noSearchResults && searchQuery?.query && (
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
  CellContext<
    typeof assetBalancesTableFeatures,
    AssetRow,
    AssetRow
  >["row"]["original"] &
    TProps
>;

const BalanceCell: AssetCellComponent = ({ amount, usdValue }) => (
  <div className="ml-auto flex flex-col">
    {usdValue && (
      <div>
        <PrivateText text={usdValue.toString()} />
      </div>
    )}
    <div className="body2 whitespace-nowrap text-osmoverse-300">
      <PrivateText
        text={
          amount
            ? formatPretty(amount.hideDenom(true), { maxDecimals: 8 })
            : "0"
        }
      />
    </div>
  </div>
);

const PriceCell: AssetCellComponent = ({ currentPrice, priceChange24h }) => (
  <div className="flex flex-col">
    {currentPrice ? (
      <div>
        {currentPrice.symbol}
        <SubscriptDecimal decimal={currentPrice.toDec()} />
      </div>
    ) : (
      <div className="text-osmoverse-400">–</div>
    )}
    {priceChange24h ? (
      <PriceChange
        className="h-fit justify-start"
        overrideTextClasses="body2"
        priceChange={priceChange24h}
      />
    ) : (
      <div className="h-5" />
    )}
  </div>
);

type Action = "deposit" | "withdraw" | "trade";

const getActionOptions = (
  t: MultiLanguageT,
  showConvertButton: boolean,
  areDepositsHalted?: boolean,
  areWithdrawalsHalted?: boolean
) => {
  return [
    ...(showConvertButton
      ? [
          ...(areDepositsHalted
            ? []
            : [
                {
                  key: "deposit",
                  label: t("portfolio.deposit"),
                  icon: "deposit",
                },
              ]),
          ...(areWithdrawalsHalted
            ? []
            : [
                {
                  key: "withdraw",
                  label: t("portfolio.withdraw"),
                  icon: "withdraw",
                },
              ]),
        ]
      : []),
    { key: "trade", label: t("portfolio.trade"), icon: "arrows-swap" },
  ] as Array<{ key: Action; label: string; icon: SpriteIconId }>;
};

const AssetActionsCell: AssetCellComponent<{
  showUnverifiedAssetsSetting?: boolean;
  confirmUnverifiedAsset: (asset: {
    coinDenom: string;
    coinImageUrl?: string;
  }) => void;
}> = ({
  coinMinimalDenom,
  variantGroupKey,
  coinDenom,
  coinImageUrl,
  isVerified,
  areDepositsHalted,
  areWithdrawalsHalted,
  depositHaltReason,
  withdrawalHaltReason,
  tooltipMessage,
  showUnverifiedAssetsSetting,
  confirmUnverifiedAsset,
}) => {
  const { t } = useTranslation();
  const router = useRouter();
  const featureFlags = useFeatureFlags();

  const bridgeAsset = useBridgeStore((state) => state.bridgeAsset);

  const needsActivation = !isVerified && !showUnverifiedAssetsSetting;
  const needsConversion = coinMinimalDenom !== variantGroupKey;

  // Only variants that convert 1:1 (members of an active alloy) come back as
  // asset variants, so the button never opens a modal with nothing in it.
  const { address } = useWallet();
  const { assetVariants } = useConvertibleAssetVariants({
    address,
    enabled: Boolean(featureFlags.alloyedAssets) && needsConversion,
  });
  const isConvertible = Boolean(
    assetVariants?.some(
      (variant) => variant.amount.currency.coinMinimalDenom === coinMinimalDenom
    )
  );
  const showConvertButton =
    featureFlags.alloyedAssets && needsConversion && isConvertible;

  const actionOptions = getActionOptions(
    t,
    showConvertButton,
    areDepositsHalted,
    areWithdrawalsHalted
  );
  const { setIsOpenForVariant } = useAssetVariantsModalStore();

  const onSelectAction = (action: Action) => {
    if (action === "trade") {
      const to = coinMinimalDenom === "uosmo" ? ATOM_BASE_DENOM : "uosmo";
      router.push(`/?from=${coinMinimalDenom}&to=${to}`);
    } else if (action === "deposit") {
      if (areDepositsHalted) return;
      bridgeAsset({
        anyDenom: coinMinimalDenom,
        direction: "deposit",
      });
    } else if (action === "withdraw") {
      if (areWithdrawalsHalted) return;
      bridgeAsset({
        anyDenom: coinMinimalDenom,
        direction: "withdraw",
      });
    }
  };

  return (
    <div className="flex items-center justify-end gap-2 text-wosmongton-200">
      {needsActivation && (
        <Button
          variant="secondary"
          className="max-h-12 rounded-[48px] bg-osmoverse-alpha-850 hover:bg-osmoverse-alpha-800"
          onClick={(e) => {
            e.stopPropagation();
            e.preventDefault();
            confirmUnverifiedAsset({ coinDenom, coinImageUrl });
          }}
        >
          {t("assets.table.activate")}
        </Button>
      )}
      {!needsActivation && (
        <>
          {showConvertButton ? (
            <Button
              variant="secondary"
              className="max-h-12 rounded-[48px] bg-osmoverse-alpha-850 hover:bg-osmoverse-alpha-800"
              onClick={(e) => {
                e.stopPropagation();
                e.preventDefault();
                setIsOpenForVariant(coinMinimalDenom);
              }}
            >
              {t("portfolio.convert")}
            </Button>
          ) : (
            <>
              {areDepositsHalted ? (
                <Tooltip
                  content={
                    tooltipMessage ?? t(depositHaltReasonKey(depositHaltReason))
                  }
                >
                  <Button
                    size="icon"
                    variant="secondary"
                    className="bg-osmoverse-alpha-850 hover:bg-osmoverse-alpha-800 shrink-0"
                    disabled
                  >
                    <Icon id="deposit" height={20} width={20} />
                  </Button>
                </Tooltip>
              ) : (
                <Button
                  size="icon"
                  variant="secondary"
                  className="bg-osmoverse-alpha-850 hover:bg-osmoverse-alpha-800 shrink-0"
                  onClick={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    bridgeAsset({
                      anyDenom: coinMinimalDenom,
                      direction: "deposit",
                    });
                  }}
                >
                  <Icon id="deposit" height={20} width={20} />
                </Button>
              )}
              {areWithdrawalsHalted ? (
                <Tooltip
                  content={
                    tooltipMessage ??
                    t(withdrawalHaltReasonKey(withdrawalHaltReason))
                  }
                >
                  <Button
                    size="icon"
                    variant="secondary"
                    className="bg-osmoverse-alpha-850 hover:bg-osmoverse-alpha-800 shrink-0"
                    disabled
                  >
                    <Icon id="withdraw" height={20} width={20} />
                  </Button>
                </Tooltip>
              ) : (
                <Button
                  size="icon"
                  variant="secondary"
                  className="bg-osmoverse-alpha-850 hover:bg-osmoverse-alpha-800 shrink-0"
                  onClick={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    bridgeAsset({
                      anyDenom: coinMinimalDenom,
                      direction: "withdraw",
                    });
                  }}
                >
                  <Icon id="withdraw" height={20} width={20} />
                </Button>
              )}
            </>
          )}
        </>
      )}
      <AssetActionsDropdown
        disabled={needsActivation}
        actionOptions={actionOptions}
        onSelectAction={onSelectAction}
      />
    </div>
  );
};

const AssetActionsDropdown: FunctionComponent<{
  disabled?: boolean;
  actionOptions: {
    key: Action;
    label: string;
    icon: SpriteIconId;
  }[];
  onSelectAction: (key: Action) => void;
}> = ({ actionOptions, onSelectAction, disabled }) => {
  return (
    <Popover className="relative shrink-0">
      {() => (
        <>
          <PopoverButton
            as={Button}
            size="icon"
            variant="ghost"
            disabled={disabled}
          >
            <Icon id="dots-three-vertical" width={24} height={24} />
          </PopoverButton>

          <PopoverPanel className="absolute right-0 z-50 mt-3 w-[320px]">
            {({ close }) => (
              <div className="flex flex-col gap-3 rounded-2xl border border-osmoverse-700 bg-osmoverse-825 p-2">
                {actionOptions.map(({ key, label, icon }) => (
                  <button
                    key={key}
                    className="body2 flex place-content-between items-center gap-2 rounded-xl !px-3 !py-1 text-osmoverse-200 hover:bg-osmoverse-700"
                    onClick={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      onSelectAction(key);
                      close();
                    }}
                  >
                    <span className="subtitle1 flex items-center gap-3 whitespace-nowrap text-white-full">
                      <span className="flex h-10 w-10 items-center justify-center">
                        <Icon
                          id={icon}
                          width={24}
                          height={24}
                          className="text-wosmongton-300"
                        />
                      </span>
                      {label}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </PopoverPanel>
        </>
      )}
    </Popover>
  );
};
