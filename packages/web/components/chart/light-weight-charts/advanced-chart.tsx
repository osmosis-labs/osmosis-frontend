import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useFeatureFlags } from "~/hooks";
import type {
  ChartingLibraryWidgetOptions,
  IChartingLibraryWidget,
  ResolutionString,
} from "~/public/tradingview";
import { theme } from "~/tailwind.config";

/** A horizontal marker at a price on the chart, e.g. one of the user's open orders. */
export interface ChartPriceLine {
  /** Stable per order, so the chart refits only when the set of orders changes. */
  id: string;
  /** In the chart's price units. */
  price: number;
  side: "bid" | "ask";
}

type AdvancedChartProps = Omit<
  Partial<ChartingLibraryWidgetOptions>,
  "symbol"
> & {
  coinDenom: string;
  /** Drawn on the chart once it has data. Memoize: a new array redraws them. */
  priceLines?: ChartPriceLine[];
};

export const AdvancedChart = (props: AdvancedChartProps) => {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [isReady, setIsReady] = useState(false);

  const featureFlags = useFeatureFlags();
  const themeOptions: Partial<ChartingLibraryWidgetOptions> = {
    theme: "dark",
    overrides: {
      "paneProperties.background": theme.colors.osmoverse[1000],
      "paneProperties.horzGridProperties.color": theme.colors.osmoverse[1000],
      "paneProperties.vertGridProperties.color": theme.colors.osmoverse[1000],
      "linetoolarc.backgroundColor": theme.colors.osmoverse[850],
      "linetoolnote.backgroundColor": theme.colors.osmoverse[850],
      "linetooltext.backgroundColor": theme.colors.osmoverse[850],
      "linetoolbrush.backgroundColor": theme.colors.osmoverse[850],
      "paneProperties.crossHairProperties.style": 1,
      "paneProperties.legendProperties.showBarChange": false,
      "paneProperties.backgroundType": "solid",

      "mainSeriesProperties.style": 1,
      "mainSeriesProperties.candleStyle.upColor": theme.colors.bullish[400],
      "mainSeriesProperties.candleStyle.borderUpColor":
        theme.colors.bullish[400],
      "mainSeriesProperties.candleStyle.wickUpColor": theme.colors.bullish[400],
      "mainSeriesProperties.statusViewStyle.symbolTextSource": "ticker",

      "scalesProperties.textColor": theme.colors.white.full,
      "scalesProperties.backgroundColor": theme.colors.osmoverse[1000],
      "scalesProperties.lineColor": theme.colors.osmoverse[1000],
    },
    studies_overrides: {
      "volume.volume.color.1": theme.colors.bullish[400],
      "volume.volume ma.visible": false,
    },

    loading_screen: {
      backgroundColor: theme.colors.osmoverse[1000],
      foregroundColor: theme.colors.osmoverse[1000],
    },
  };

  // The live widget and the symbol it shows.
  const widgetRef = useRef<IChartingLibraryWidget | null>(null);
  const symbolRef = useRef<string | null>(null);
  // The symbol whose bars have loaded. A symbol switch clears the chart's
  // drawings, so lines are only drawn once the new symbol's data is in.
  const loadedSymbolRef = useRef<string | null>(null);
  const onDataLoadedRef = useRef<(() => void) | null>(null);
  // The set of lines the price scale was last fitted for, and whether that
  // fit took the scale off autoscale (so it can be handed back).
  const fittedKeyRef = useRef<string | null>(null);
  const widenedRef = useRef(false);

  // Reads the latest props without re-creating the widget when they change.
  const createWidget = useEffectEvent((container: HTMLDivElement) => {
    const widgetOptions: ChartingLibraryWidgetOptions = {
      symbol: props.coinDenom,
      datafeed: props.datafeed!,
      interval: "1d" as ResolutionString,
      container,
      library_path: "/tradingview/",
      custom_css_url: "/tradingview/custom-limit.css",
      custom_font_family: '"Inter", sans-serif',
      locale: "en",
      disabled_features: [
        "header_symbol_search",
        "header_compare",
        "symbol_search_hot_key",
        "symbol_info",
        "go_to_date",
        "header_quick_search",
        "header_symbol_search",
        "symbol_search_hot_key",
        "compare_symbol_search_spread_operators",
        "studies_symbol_search_spread_operators",
        "use_localstorage_for_settings",
      ],
      enabled_features: [
        "remove_library_container_border",
        "hide_last_na_study_output",
        "dont_show_boolean_study_arguments",
        "hide_left_toolbar_by_default",
      ],
      autosize: true,
      ...themeOptions,
      ...props,
    };

    const widget = new TradingView.widget(widgetOptions);
    widgetRef.current = widget;
    symbolRef.current = props.coinDenom;
    widget.onChartReady(() => {
      widget
        .activeChart()
        .onDataLoaded()
        .subscribe(null, () => {
          loadedSymbolRef.current = symbolRef.current;
          onDataLoadedRef.current?.();
        });
      setIsReady(true);
    });
    return widget;
  });

  // A new denom is switched on the existing chart. Rebuilding the widget
  // instead blanks the chart behind the loading overlay until it is ready.
  useEffect(() => {
    if (!isReady || symbolRef.current === props.coinDenom) return;
    loadedSymbolRef.current = null;
    fittedKeyRef.current = null;
    widgetRef.current?.activeChart().setSymbol(props.coinDenom);
    symbolRef.current = props.coinDenom;
  }, [isReady, props.coinDenom]);

  // Draws the price lines on the live chart and removes them when they change,
  // the symbol changes, or the chart unmounts.
  const { priceLines, coinDenom } = props;
  useEffect(() => {
    if (!isReady) return;
    const chart = widgetRef.current?.activeChart();
    if (!chart) return;
    if (!priceLines?.length) {
      // The last line is gone: give back autoscale if a fit had taken it.
      fittedKeyRef.current = null;
      if (widenedRef.current) {
        widenedRef.current = false;
        try {
          chart.getPanes()[0]?.getMainSourcePriceScale()?.setAutoScale(true);
        } catch {
          // no scale to restore
        }
      }
      return;
    }

    let drawn: { remove: () => void }[] = [];
    const clear = () => {
      for (const line of drawn) {
        try {
          line.remove();
        } catch {
          // already gone with the widget
        }
      }
      drawn = [];
    };
    const draw = () => {
      clear();
      // A plain locked horizontal line: the line and its price on the axis,
      // with no label box (an order line always draws one).
      const time = Math.floor(Date.now() / 1000);
      for (const { price, side } of priceLines) {
        const color =
          side === "bid" ? theme.colors.bullish[400] : theme.colors.rust[400];
        try {
          const id = chart.createShape(
            { time, price },
            {
              shape: "horizontal_line",
              lock: true,
              disableSelection: true,
              disableSave: true,
              disableUndo: true,
              overrides: {
                linecolor: color,
                linestyle: 2,
                linewidth: 1,
                showPrice: true,
                showLabel: false,
              },
            }
          );
          if (id) drawn.push({ remove: () => chart.removeEntity(id) });
        } catch {
          // With an empty series there is nothing to draw against, so the
          // line is skipped.
        }
      }
      fitToLines();
    };
    // Lines don't count toward autoscale, so a line outside the visible prices
    // is off screen. Widen the price scale to include every line once per set
    // of orders (keyed by order, not price, so a quote price refresh doesn't
    // refit and undo the user's own zoom).
    const fitToLines = () => {
      const key = priceLines
        .map(({ id }) => id)
        .sort()
        .join("|");
      if (!drawn.length || fittedKeyRef.current === key) return;
      fittedKeyRef.current = key;
      try {
        const scale = chart.getPanes()[0]?.getMainSourcePriceScale();
        const range = scale?.getVisiblePriceRange();
        if (!scale || !range) return;
        const prices = priceLines.map(({ price }) => price);
        const low = Math.min(range.from, ...prices);
        const high = Math.max(range.to, ...prices);
        if (low >= range.from && high <= range.to) return;
        const pad = (high - low) * 0.05;
        scale.setVisiblePriceRange({ from: low - pad, to: high + pad });
        widenedRef.current = true;
      } catch {
        // Leave the scale as it is if the chart can't report one.
      }
    };

    onDataLoadedRef.current = draw;
    if (loadedSymbolRef.current === coinDenom) draw();
    return () => {
      onDataLoadedRef.current = null;
      clear();
    };
  }, [isReady, priceLines, coinDenom]);

  const isFeatureFlagsInitialized = featureFlags._isInitialized;
  useEffect(() => {
    if (!container || !isFeatureFlagsInitialized) return;

    let widget: { remove: () => void } | undefined;
    let intervalId: ReturnType<typeof setInterval> | undefined;

    const tryInit = () => {
      if (widget) return true;
      // The TradingView script may not have loaded yet; wait for it.
      if (typeof window === "undefined" || !(window as any).TradingView) {
        return false;
      }
      widget = createWidget(container);
      return true;
    };

    if (!tryInit()) {
      intervalId = setInterval(() => {
        if (tryInit() && intervalId) clearInterval(intervalId);
      }, 200);
    }

    return () => {
      if (intervalId) clearInterval(intervalId);
      widget?.remove();
      widgetRef.current = null;
      symbolRef.current = null;
      loadedSymbolRef.current = null;
      onDataLoadedRef.current = null;
      setIsReady(false);
    };
  }, [container, isFeatureFlagsInitialized]);

  return (
    <div className="relative h-full w-full">
      {/* TradingView owns this div, no React children inside it */}
      <div className="h-full w-full" ref={setContainer} />
      {!isReady && (
        <div className="pointer-events-none absolute inset-0 z-10 bg-osmoverse-1000" />
      )}
    </div>
  );
};
