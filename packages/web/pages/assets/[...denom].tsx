import { dehydrate, QueryClient } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import {
  GetStaticPathsResult,
  GetStaticPropsContext,
  InferGetStaticPropsType,
} from "next";
import Image from "next/image";
import { useRouter } from "next/router";
import Script from "next/script";
import { NextSeo } from "next-seo";
import { useQueryState } from "nuqs";
import { FunctionComponent, memo, useEffect, useMemo } from "react";
import { useLocalStorage } from "react-use";

import { AlloyedAssetsSection } from "~/components/alloyed-assets";
import { Icon } from "~/components/assets";
import { LinkButton } from "~/components/buttons/link-button";
import { LinkifiedText } from "~/components/linkified-text";
import { AssetBalance } from "~/components/pages/asset-info-page/balance";
import { AssetPriceChart } from "~/components/pages/asset-info-page/chart";
import {
  AssetDetails,
  AssetStats,
} from "~/components/pages/asset-info-page/details";
import { AssetNavigation } from "~/components/pages/asset-info-page/navigation";
import { AssetOrderHistory } from "~/components/pages/asset-info-page/orders";
import { AssetPools } from "~/components/pages/asset-info-page/pools";
import {
  USDC_BASE_DENOM,
  USDT_BASE_DENOM,
} from "~/components/place-limit-tool/defaults";
import { SwapToolProps } from "~/components/swap-tool";
import { TradeTool } from "~/components/trade-tool";
import {
  TradesAggregatesPanel,
  TradesSection,
} from "~/components/trades/trades-section";
import {
  useAssetInfoConfig,
  useFeatureFlags,
  useNavBar,
  useTranslation,
} from "~/hooks";
import { useAssetInfo } from "~/hooks/use-asset-info";
import { AssetInfoViewProvider } from "~/hooks/use-asset-info-view";
import { Breakpoint, useWindowSize } from "~/hooks/window/use-window-size";
import { PreviousTrade, SwapPreviousTradeKey } from "~/pages";
import { api } from "~/utils/trpc";

type AssetInfoPageStaticProps = InferGetStaticPropsType<typeof getStaticProps>;

const AssetInfoPage: FunctionComponent<AssetInfoPageStaticProps> = memo(
  (props) => {
    const featureFlags = useFeatureFlags();
    const router = useRouter();

    const { asset: token, denom, isAssetLoading } = useAssetInfo();

    useEffect(() => {
      if (
        (typeof featureFlags.tokenInfo !== "undefined" &&
          !featureFlags.tokenInfo) ||
        (!isAssetLoading && !token)
      ) {
        router.push("/assets");
      }
    }, [denom, featureFlags.tokenInfo, isAssetLoading, router, token]);

    if (!token) return;

    return <AssetInfoView {...props} />;
  }
);

const AssetInfoView: FunctionComponent<AssetInfoPageStaticProps> = memo(() => {
  const { t } = useTranslation();
  const router = useRouter();
  const [previousTrade, setPreviousTrade] =
    useLocalStorage<PreviousTrade>(SwapPreviousTradeKey);

  const {
    title,
    coinGeckoId,
    asset,
    description,
    denom: routerDenom,
  } = useAssetInfo();

  useEffect(() => {
    if (asset?.coinMinimalDenom && routerDenom !== asset.coinMinimalDenom) {
      router.push(`/assets/${encodeURIComponent(asset.coinMinimalDenom)}`);
    }
  }, [asset, router, routerDenom]);

  const assetInfoConfig = useAssetInfoConfig(
    asset.coinDenom,
    asset.coinMinimalDenom,
    coinGeckoId,
    true
  );

  const swapToolProps: SwapToolProps = useMemo(
    () => ({
      fixedWidth: true,
      useQueryParams: false,
      useOtherCurrencies: true,
      initialSendTokenDenom:
        asset.coinMinimalDenom === USDC_BASE_DENOM ? "uosmo" : USDC_BASE_DENOM,
      initialOutTokenDenom: asset.coinMinimalDenom,
    }),
    [asset.coinMinimalDenom]
  );
  const [ref] = useQueryState("ref");

  // The page lays the trade tool out in one of two places by width. Only the
  // visible one is mounted, so the hidden copy doesn't poll depth and orders
  // too. Nothing is mounted until the width is known.
  const { width, isMobile: isBelowXl } = useWindowSize(Breakpoint.xl);
  const showNarrowTradeTool = width > 0 && isBelowXl;
  const showWideTradeTool = width > 0 && !isBelowXl;

  useNavBar({
    title: (
      <LinkButton
        className="mr-auto md:invisible"
        icon={
          <Image
            alt="left"
            src="/icons/arrow-left.svg"
            width={24}
            height={24}
            className="text-osmoverse-200"
          />
        }
        label={ref === "portfolio" ? t("menu.portfolio") : t("menu.assets")}
        ariaLabel={ref === "portfolio" ? t("menu.portfolio") : t("menu.assets")}
        href={ref === "portfolio" ? "/portfolio" : "/assets"}
      />
    ),
    ctas: [],
  });

  const contextValue = useMemo(
    () => ({
      assetInfoConfig,
    }),
    [assetInfoConfig]
  );

  if (!asset) {
    return null;
  }

  /**
   * Give the Buy/Sell tools a valid quote from the first render. An empty
   * or same-as-asset quote would only be fixed by an effect after the
   * Buy/Sell click, which is the pattern that froze this page.
   */
  const quoteDenom =
    previousTrade?.quoteDenom &&
    previousTrade.quoteDenom !== asset.coinMinimalDenom
      ? previousTrade.quoteDenom
      : asset.coinMinimalDenom === USDC_BASE_DENOM
        ? USDT_BASE_DENOM
        : USDC_BASE_DENOM;

  const tradeToolProps = {
    swapToolProps,
    // The orders card links to the order history itself.
    showOrderHistoryLink: false,
    setPreviousTrade,
    previousTrade: {
      baseDenom: asset.coinMinimalDenom,
      sendTokenDenom: swapToolProps.initialSendTokenDenom ?? "",
      outTokenDenom: swapToolProps.initialOutTokenDenom ?? "",
      quoteDenom,
    },
  };

  return (
    <AssetInfoViewProvider value={contextValue}>
      <Script
        src="/tradingview/charting_library.standalone.js"
        strategy="afterInteractive"
      />
      <NextSeo
        title={`${
          title ? `${title} (${asset.coinDenom})` : asset.coinDenom
        } | Osmosis`}
        description={description}
      />
      <main className="mx-auto flex max-w-7xl flex-col gap-8 px-10 pb-11 xs:px-2">
        <LinkButton
          className="mr-auto hidden md:flex"
          icon={
            <Image
              alt="left"
              src="/icons/arrow-left.svg"
              width={24}
              height={24}
              className="text-osmoverse-200"
            />
          }
          label={t("menu.assets")}
          ariaLabel={t("menu.assets")}
          href="/assets"
        />
        <div className="grid grid-cols-tokenpage gap-11 xl:flex xl:flex-col sm:gap-10">
          <div className="flex flex-col gap-12 sm:gap-10">
            {/* Chart, then (at 1280px and below) the trading cards, at the
                cards' spacing. */}
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-5">
                <AssetNavigation />
                <AssetPriceChart />
              </div>
              {/* At 1280px and below the page is one column: the widget with its
                  book beside it under the chart, then the balance with the
                  user's orders beside it, spaced as one group. */}
              <div className="hidden flex-col gap-4 xl:flex">
                {showNarrowTradeTool && (
                  <TradeTool {...tradeToolProps} bookLayout="beside" />
                )}
                {/* Balance under the widget and orders under the book, at
                    their widths. The balance sets the row's height; the orders
                    fill it and scroll, until the two stack below 1024px. */}
                <div className="flex gap-4 lg:flex-col">
                  <AssetBalance className="w-[420px] shrink-0 lg:w-full" />
                  <div className="relative min-w-0 flex-1 lg:w-full">
                    <div className="absolute inset-0 lg:static">
                      {showNarrowTradeTool && <AssetOrderHistory />}
                    </div>
                  </div>
                </div>
              </div>
            </div>
            {asset.tooltipMessage && (
              <div className="flex items-start gap-3 rounded-2xl border border-osmoverse-700 bg-osmoverse-825 p-4">
                <Icon
                  id="info"
                  className="mt-0.5 h-5 w-5 shrink-0 text-osmoverse-300"
                />
                <LinkifiedText
                  text={asset.tooltipMessage}
                  className="body2 text-osmoverse-200"
                />
              </div>
            )}
            <div className="flex flex-col gap-4">
              <AssetDetails />
              <AssetStats className="hidden xl:flex" />
            </div>
            <AssetPools
              coinMinimalDenom={asset.coinMinimalDenom}
              coinDenom={asset.coinDenom}
            />
            {/* Trading activity sits in the sidebar on wide screens. */}
            <TradesSection
              scope="asset"
              coinMinimalDenom={asset.coinMinimalDenom}
              aggregatesClassName="hidden xl:flex"
            />
            {!asset.areTransfersDisabled && asset.contract ? (
              <AlloyedAssetsSection
                className="hidden xl:block"
                title={title ?? asset.coinDenom}
                denom={asset.coinDenom}
                coinMinimalDenom={asset.coinMinimalDenom}
                contractAddress={asset.contract}
              />
            ) : null}
          </div>

          <div className="flex flex-col gap-11 sm:gap-10">
            <div className="xl:hidden">
              {/* The balance sits in the widget's stack, at its spacing. */}
              {showWideTradeTool && (
                <TradeTool {...tradeToolProps} bookLayout="below">
                  <AssetOrderHistory />
                  <AssetBalance />
                </TradeTool>
              )}
            </div>
            <AssetStats className="xl:hidden" />
            <TradesAggregatesPanel
              scope="asset"
              coinMinimalDenom={asset.coinMinimalDenom}
              className="xl:hidden"
            />
            {!asset.areTransfersDisabled && asset.contract ? (
              <AlloyedAssetsSection
                className="xl:hidden"
                title={title ?? asset.coinDenom}
                denom={asset.coinDenom}
                coinMinimalDenom={asset.coinMinimalDenom}
                contractAddress={asset.contract}
              />
            ) : null}
          </div>
        </div>
      </main>
    </AssetInfoViewProvider>
  );
});

export default AssetInfoPage;

/**
 * Asset page paths prerendered at build: those with 200+ weekly views on
 * app.osmosis.zone (Cloudflare analytics, 7 days to 2026-11-02). Pages are cached by path, so a
 * symbol and its denom (`OSMO`, `uosmo`) are separate entries.
 *
 * The list is fixed so the build makes no network calls and renders the same
 * pages every time. Rendering them also fails the build if this page breaks.
 * Every other path renders on its first request (`fallback: "blocking"`). An
 * entry that leaves the asset list still renders; it just has no prefetched asset.
 */
const BUILD_TIME_ASSET_PATHS = [
  "ibc/BC26A7A805ECD6822719472BCB7842A48EF09DF206182F8F259B2593EB5D23FB", // ATONE
  "ibc/B9E0A1A524E98BB407D3CED8720EFEFD186002F90C1B1B7964811DD0CCC12228", // HUAHUA
  "ibc/CE5BFF1D9BADA03BB5CCA5F56939392A761B53A10FBD03B37506669C3218D3B2", // HASH
  "uosmo",
  "ibc/F16FDC11A7662B86BC0B9CE61871CBACF7C20606F95E86260FD38915184B75B4", // L1
  "ATONE",
  "BTC",
  "HASH",
  "ibc/27394FB092D2ECCD56123C74F36E4C1F926001CEADA9CA97EA622B25F41E5EB2", // ATOM
  "factory/osmo1z6r6qdknhgsc0zeracktgpcxf43j6sekq07nw8sxduc9lg0qjjlqfu25e3/alloyed/allBTC",
  "OSMO",
  // ETH, below the cutoff (48-82 weekly views) but kept alongside BTC.
  "ETH",
  "factory/osmo1k6c8jln7ejuqwtqmay3yvzrg3kueaczl96pk067ldg8u835w0yhsw27twm/alloyed/allETH",
  "WETH",
];

export const getStaticPaths = async (): Promise<GetStaticPathsResult> => ({
  paths: BUILD_TIME_ASSET_PATHS.map((path) => ({
    params: { denom: path.split("/") },
  })),
  fallback: "blocking",
});

export const getStaticProps = async ({ params }: GetStaticPropsContext) => {
  const denom = params?.denom as string[];
  const tokenDenom = denom.join("/");

  // Reject unknown denoms with 404 before hydrating query state. Returning
  // `{ notFound: true }` passes `data: null` to OpenNext's cache adapter,
  // which deletes rather than writes to R2, preventing unbounded cache growth.
  const [{ getAsset, superjson }, { AssetLists }] = await Promise.all([
    import("@osmosis-labs/server"),
    import("~/config/generated/asset-lists"),
  ]);
  let asset: ReturnType<typeof getAsset>;
  try {
    asset = getAsset({ assetLists: AssetLists, anyDenom: tokenDenom });
  } catch {
    return {
      notFound: true as const,
    };
  }

  // Seed the exact `edge.assets.getUserAsset` cache entry that `useAssetInfo`
  // reads on mount. Without a `userOsmoAddress`, the tRPC procedure just
  // returns `getAsset(...)`, so seeding directly avoids bundling `appRouter`
  // and its server routers into the frontend Worker.
  const queryClient = new QueryClient();
  queryClient.setQueryData(
    getQueryKey(
      api.edge.assets.getUserAsset,
      { findMinDenomOrSymbol: tokenDenom },
      "query"
    ),
    asset
  );

  return {
    props: {
      trpcState: superjson.serialize(dehydrate(queryClient)),
    },
    // Next.js will attempt to re-generate the page:
    // - When a request comes in
    // - At most once every 7200 seconds (2 hours)
    revalidate: 7200, // In seconds
  };
};
