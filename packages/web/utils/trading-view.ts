import {
  AvailableRangeValues,
  TokenHistoricalPrice,
} from "@osmosis-labs/server";
import { isNumeric } from "@osmosis-labs/utils";

import type {
  DatafeedConfiguration,
  ErrorCallback,
  HistoryCallback,
  IBasicDataFeed,
  LibrarySymbolInfo,
  OnReadyCallback,
  ResolutionString,
  ResolveCallback,
  SearchSymbolsCallback,
  Timezone,
} from "~/public/tradingview";
import type { TRPCUtils } from "~/utils/trpc";

const configurationData: DatafeedConfiguration = {
  supported_resolutions: ["5", "15", "60", "240", "1440"] as ResolutionString[],
  exchanges: [
    {
      value: "Osmosis", // `exchange` argument for the `searchSymbols` method, if a user selects this exchange
      name: "Osmosis", // filter name
      desc: "Osmosis DEX", // full exchange name displayed in the filter popup
    },
  ],
  symbols_types: [
    {
      name: "crypto",
      value: "crypto", // `symbolType` argument for the `searchSymbols` method, if a user selects this symbol type
    },
  ],
};

export const historicalDatafeed: (utils: TRPCUtils) => IBasicDataFeed = ({
  api,
  queryClient,
}) => ({
  onReady(callback: OnReadyCallback) {
    setTimeout(() => callback(configurationData), 0);
  },
  searchSymbols: (
    _: string,
    __: string,
    ___: string,
    onResult: SearchSymbolsCallback
  ) => {
    onResult([]);
  },
  resolveSymbol: async (
    denom: string,
    onResult: ResolveCallback,
    onError: ErrorCallback
  ) => {
    try {
      const asset = await queryClient.query(
        api.edge.assets.getUserAsset.queryOptions({
          findMinDenomOrSymbol: denom,
        })
      );

      const pricescale = 10 ** 6;

      const symbolInfo: LibrarySymbolInfo = {
        ticker: asset.coinName,
        name: asset.coinDenom,
        base_name: [asset.coinMinimalDenom],
        description: asset.coinName,
        type: "crypto",
        exchange: "Osmosis",
        listed_exchange: "Osmosis",
        has_intraday: true,
        has_daily: true,
        minmov: 1,
        pricescale,
        session: "24x7",
        /* intraday_multipliers: ["5", "60", "720", "1440", "1440"], */
        supported_resolutions: configurationData.supported_resolutions!,
        data_status: "endofday",
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone as Timezone,
        format: "price",
      };

      setTimeout(() => onResult(symbolInfo), 0);
    } catch (error) {
      setTimeout(() => onError((error as Error).message), 0);
    }
  },

  getBars: async (
    symbolInfo: LibrarySymbolInfo,
    resolution: ResolutionString,
    periodParams: {
      countBack: number;
      from: number;
      to: number;
      firstDataRequest: boolean;
    },
    onResult: HistoryCallback,
    onError: ErrorCallback
  ) => {
    try {
      if (!symbolInfo) return;

      const { countBack, firstDataRequest } = periodParams;

      const customTimeFrame = {
        timeFrame: 5,
      };

      // Check if resolution is a numeric string
      if (isNumeric(resolution)) {
        const parsedTimeFrame = parseInt(resolution, 10);
        customTimeFrame.timeFrame = AvailableRangeValues.includes(
          parsedTimeFrame as any
        )
          ? parsedTimeFrame
          : 5; // Default to 5 if not in allowed ranges
      } else {
        // Handle non-numeric resolutions through the switch
        switch (resolution) {
          case "1D":
            customTimeFrame.timeFrame = 60;
            break;
          case "1W":
            customTimeFrame.timeFrame = 720;
            break;
          case "1M":
            customTimeFrame.timeFrame = 1440;
            break;
          case "12M":
            customTimeFrame.timeFrame = 1440;
            break;
          default:
            customTimeFrame.timeFrame = 5; // Default value
        }
      }

      let bars: TokenHistoricalPrice[] = [];

      bars = await queryClient.query(
        api.edge.assets.getAssetHistoricalPrice.queryOptions(
          {
            coinMinimalDenom: symbolInfo.base_name
              ? symbolInfo.base_name[0]
              : symbolInfo.name,
            timeFrame: {
              custom: customTimeFrame,
            },
            realtime: true,
          },
          // The procedure's defaults keep non-realtime history fresh for 60s;
          // realtime bars must always be fetched.
          { staleTime: 0 }
        )
      );

      if (bars.length === 0 || bars.length < countBack) {
        onResult([], {
          noData: true,
        });

        return;
      }

      if (firstDataRequest) {
        onResult(
          bars.map((bar) => ({
            ...bar,
            time: bar.time * 1000,
          })),
          {
            noData: false,
          }
        );
      }
    } catch (error) {
      onError((error as Error).message);
    }
  },

  subscribeBars() {},

  unsubscribeBars: () => {},
});
