import type { RatePretty } from "@osmosis-labs/unit";
import { useQuery } from "@tanstack/react-query";
import classNames from "classnames";
import { FunctionComponent } from "react";

import { CoinsIcon } from "~/components/assets/coins-icon";
import { CreditCardIcon } from "~/components/assets/credit-card-icon";
import { Sparkline } from "~/components/chart/sparkline";
import { SkeletonLoader } from "~/components/loaders/skeleton-loader";
import { Button } from "~/components/ui/button";
import { EntityImage } from "~/components/ui/entity-image";
import { useFeatureFlags, useIsDesktop, useTranslation } from "~/hooks";
import { useBridgeStore } from "~/hooks/bridge";
import { useWallet } from "~/hooks/use-wallet";
import { theme } from "~/tailwind.config";
import { formatPretty } from "~/utils/formatter";
import { useTRPC } from "~/utils/trpc";

export const NavbarOsmoPrice = () => {
  const api = useTRPC();
  const { t } = useTranslation();
  const flags = useFeatureFlags();
  const isDesktop = useIsDesktop();
  const fiatRampSelection = useBridgeStore((state) => state.fiatRampSelection);
  const { isWalletConnected } = useWallet();

  // NavbarOsmoPrice only renders in the desktop sidebar (`md:hidden`).
  const { data: osmo, isPending } = useQuery(
    api.edge.assets.getMarketAsset.queryOptions(
      {
        findMinDenomOrSymbol: "OSMO",
      },
      {
        enabled: isDesktop,
      }
    )
  );

  // The price can be unavailable (data-services outage): it shows "–", and
  // Buy tokens still renders.
  const price = osmo?.currentPrice;

  return (
    <div className="flex flex-col gap-6 px-2">
      <div className="flex items-center justify-between px-2">
        <SkeletonLoader
          isLoaded={price?.isReady ?? !isPending}
          className="min-w-[70px]"
        >
          <div className="flex items-center gap-1">
            <EntityImage
              name={osmo?.coinName ?? "Osmosis"}
              symbol={osmo?.coinDenom ?? "OSMO"}
              logoURIs={{
                png: osmo?.coinImageUrl,
              }}
              width={20}
              height={20}
            />

            <p className="mt-[3px]">
              {price
                ? formatPretty(price, {
                    maxDecimals: 6,
                    maximumSignificantDigits: undefined,
                    maximumFractionDigits: 3,
                    notation: "standard",
                  })
                : "–"}
            </p>
          </div>
        </SkeletonLoader>

        {flags.sidebarOsmoChangeAndChart && (
          <OsmoPriceAndChart
            priceChange24h={osmo?.priceChange24h}
            isLoadingPriceChange={isPending}
            enabled={isDesktop}
          />
        )}
      </div>

      {isWalletConnected && (
        <SkeletonLoader isLoaded={!isPending}>
          <Button
            variant="outline"
            className="button group relative flex w-full items-center justify-center gap-2 overflow-hidden !rounded-full border-osmoverse-700 font-bold text-osmoverse-100 transition-all duration-300 ease-in-out hover:border-none hover:bg-gradient-positive hover:text-osmoverse-1000"
            onClick={() => fiatRampSelection()}
          >
            <CreditCardIcon
              isAnimated
              classes={{
                container: "z-10",
                backCard: "group-hover:stroke-[2]",
                frontCard: "group-hover:fill-[#71B5EB] group-hover:stroke-[2]",
              }}
            />{" "}
            <span className="z-10 mt-0.5 flex-shrink-0">{t("buyTokens")}</span>{" "}
            <CoinsIcon
              className={classNames(
                "invisible absolute top-0 -translate-y-full transform transition-transform ease-linear",
                "group-hover:visible group-hover:translate-y-[30%] group-hover:duration-[3s]"
              )}
            />
          </Button>
        </SkeletonLoader>
      )}
    </div>
  );
};

const OsmoPriceAndChart: FunctionComponent<{
  priceChange24h?: RatePretty;
  isLoadingPriceChange: boolean;
  enabled: boolean;
}> = ({ priceChange24h, isLoadingPriceChange, enabled }) => {
  const api = useTRPC();
  const { data: recentPrices = [], isLoading: isLoadingHistoricalPrices } =
    useQuery(
      api.edge.assets.getAssetHistoricalPrice.queryOptions(
        {
          coinMinimalDenom: "uosmo",
          timeFrame: "1D",
        },
        {
          enabled,
        }
      )
    );

  const isNumberGoUp = priceChange24h?.toDec().isPositive();

  return (
    <SkeletonLoader
      isLoaded={!isLoadingPriceChange && !isLoadingHistoricalPrices}
      className="flex min-h-[23px] min-w-[85px] items-center justify-end gap-1.5"
    >
      <Sparkline
        data={recentPrices.map((price) => price.close)}
        width={25}
        height={24}
        lineWidth={2}
        color={
          isNumberGoUp ? theme.colors.bullish[400] : theme.colors.osmoverse[500]
        }
      />

      <p className={isNumberGoUp ? "text-bullish-400" : "text-osmoverse-500"}>
        {priceChange24h?.maxDecimals(2).inequalitySymbol(false).toString() ??
          ""}
      </p>
    </SkeletonLoader>
  );
};
