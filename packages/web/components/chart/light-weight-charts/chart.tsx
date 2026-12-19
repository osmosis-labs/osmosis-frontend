import dayjs from "dayjs";
import {
  ColorType,
  DeepPartial,
  LineStyle,
  MouseEventParams,
  TickMarkType,
  Time,
  TimeChartOptions,
} from "lightweight-charts";
import {
  memo,
  PropsWithChildren,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  priceFormatter,
  timepointToDate,
  timepointToString,
} from "~/components/chart/light-weight-charts/utils";
import { inter } from "~/config/fonts";
import { theme } from "~/tailwind.config";

import {
  ChartController,
  ChartControllerParams,
  Series,
} from "./chart-controller";

export const defaultLocalization: DeepPartial<
  TimeChartOptions["localization"]
> = {
  priceFormatter,
  timeFormatter: (timePoint: Time) => {
    const formatOptions: Intl.DateTimeFormatOptions = {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    };

    return timepointToString(timePoint, formatOptions, "en-US");
  },
};

const defaultOptions: DeepPartial<TimeChartOptions> = {
  layout: {
    fontFamily: inter.style.fontFamily,
    background: {
      type: ColorType.Solid,
      color: "transparent",
    },
    textColor: theme.colors.osmoverse[500],
    fontSize: 12,
    // v5 shows a TradingView logo by default; v4.1 (our previous version) had none.
    attributionLogo: false,
  },
  grid: { horzLines: { visible: false }, vertLines: { visible: false } },
  rightPriceScale: {
    autoScale: true,
    borderVisible: false,
    ticksVisible: false,
    entireTextOnly: true,
    scaleMargins: {
      top: 0.25,
      bottom: 0.1,
    },
  },
  leftPriceScale: {
    autoScale: true,
    borderVisible: false,
    ticksVisible: false,
    entireTextOnly: true,
    scaleMargins: {
      top: 0.25,
      bottom: 0.1,
    },
  },
  crosshair: {
    horzLine: {
      labelBackgroundColor: theme.colors.osmoverse[850],
      style: LineStyle.Solid,
      width: 1,
      color: `${theme.colors.osmoverse[300]}2b`,
      labelVisible: false,
    },
    vertLine: {
      labelBackgroundColor: theme.colors.osmoverse[850],
      style: LineStyle.Solid,
      width: 1,
      color: `${theme.colors.osmoverse[300]}2b`,
      labelVisible: false,
    },
  },
  handleScroll: false,
  handleScale: false,
  kineticScroll: {
    touch: false,
    mouse: false,
  },
  localization: defaultLocalization,
  timeScale: {
    timeVisible: true,
    secondsVisible: false,
    lockVisibleTimeRangeOnResize: true,
    allowBoldLabels: false,
    borderVisible: false,
    fixLeftEdge: true,
    fixRightEdge: true,
    tickMarkFormatter: (timePoint: Time, tickMarkType: TickMarkType) => {
      const formatOptions: Intl.DateTimeFormatOptions = {};

      switch (tickMarkType) {
        case TickMarkType.Year:
        case TickMarkType.Month:
        case TickMarkType.DayOfMonth:
          formatOptions.day = "numeric";
          formatOptions.month = "short";
          break;

        case TickMarkType.Time:
          formatOptions.hour = "numeric";
          formatOptions.minute = "numeric";
          break;

        case TickMarkType.TimeWithSeconds:
          formatOptions.hour = "numeric";
          formatOptions.minute = "numeric";
          formatOptions.second = "2-digit";
          break;
      }

      return timepointToString(timePoint, formatOptions, "en-US");
    },
  },
  autoSize: true,
};

const defaultOptionsWithSeries = (
  series?: Series[]
): DeepPartial<TimeChartOptions> => {
  const now = Date.now();
  const isOneDay = series?.every(({ data }) =>
    data.every(
      ({ time }) =>
        Math.abs(dayjs(timepointToDate(time)).diff(now, "days")) <= 1
    )
  );
  if (!isOneDay) return defaultOptions;
  return {
    ...defaultOptions,
    timeScale: {
      ...defaultOptions.timeScale,
      tickMarkFormatter: (timePoint: Time) =>
        timepointToString(
          timePoint,
          { hour: "numeric", minute: "numeric" },
          "en-US"
        ),
    },
  };
};

interface ChartProps<K extends Time> {
  options?: DeepPartial<TimeChartOptions>;
  series?: Series[];
  Controller: new (
    params: ChartControllerParams<TimeChartOptions, K>
  ) => ChartController<TimeChartOptions, K>;
  onCrosshairMove?: (params: MouseEventParams<K>) => void;
  onDataPointHover?: (params: MouseEventParams<K>) => void;
}

export const Chart = memo(
  <K extends Time>(props: PropsWithChildren<ChartProps<K>>) => {
    const {
      options,
      children,
      series,
      onCrosshairMove,
      onDataPointHover,
      Controller,
    } = props;
    const [container, setContainer] = useState<HTMLDivElement | null>(null);
    const chart = useRef<ChartController<TimeChartOptions, K> | undefined>(
      undefined
    );
    const lastHoverDataPointLogicalIndex =
      useRef<MouseEventParams<K>["logical"]>(undefined);

    const onCrosshairMoveInternal = useEffectEvent(
      (params: MouseEventParams<K>) => {
        onCrosshairMove?.(params);

        if (lastHoverDataPointLogicalIndex.current !== params.logical) {
          onDataPointHover?.(params);
        }
        lastHoverDataPointLogicalIndex.current = params.logical;
      }
    );

    const defaults = useMemo(() => defaultOptionsWithSeries(series), [series]);

    useEffect(() => {
      if (!container) return;
      const params = { options: { ...defaults, ...options }, series };
      if (chart.current) {
        chart.current.applyOptions(params);
        // Refit so replaced series data (e.g. a range switch) is fully in view;
        // scrolling and scaling are disabled, so users cannot do it themselves.
        chart.current.resize();
      } else {
        chart.current = new Controller({
          ...params,
          container,
          onCrosshairMove: (event) => onCrosshairMoveInternal(event),
        });
      }
    }, [container, Controller, defaults, options, series]);

    useEffect(() => {
      if (!container) return;
      const resize = () => chart.current?.resize();
      window.addEventListener("resize", resize);
      return () => {
        window.removeEventListener("resize", resize);
        chart.current?.remove();
        chart.current = undefined;
      };
    }, [container, Controller]);

    return (
      <div className="relative h-full [&_table]:table-auto" ref={setContainer}>
        {children}
      </div>
    );
  }
);
