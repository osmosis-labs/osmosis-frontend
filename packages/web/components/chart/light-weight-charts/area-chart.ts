import {
  AreaData,
  AreaSeries,
  AreaSeriesOptions,
  AreaStyleOptions,
  DeepPartial,
  ISeriesApi,
  SeriesOptionsCommon,
  Time,
  TimeChartOptions,
  WhitespaceData,
} from "lightweight-charts";

import { ChartController, ChartControllerParams } from "./chart-controller";

export class AreaChartController<
  T = TimeChartOptions,
  K = Time,
> extends ChartController<T, K> {
  series: ISeriesApi<
    "Area",
    Time,
    AreaData<Time> | WhitespaceData<Time>,
    AreaSeriesOptions,
    DeepPartial<AreaStyleOptions & SeriesOptionsCommon>
  >[] = [];

  constructor(params: ChartControllerParams<T, K>) {
    super(params);

    if (params.series && params.series.length > 0) {
      for (const s of params.series) {
        const series = this.api.addSeries(AreaSeries, s.options);
        series.setData(s.data);

        this.series.push(series);
      }
    }
  }

  override applyOptions(params: Partial<ChartControllerParams<T, K>>): void {
    super.applyOptions(params);

    if (params.series && params.series.length > 0) {
      for (const [key, s] of params.series.entries()) {
        this.series[key].applyOptions(s.options);
        if (s.data !== this.params.series?.[key]?.data) {
          this.series[key].setData(s.data);
        }
      }
      this.params.series = params.series;
    }
  }
}
