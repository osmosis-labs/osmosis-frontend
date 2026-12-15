import { createChart } from "lightweight-charts";

import { AreaChartController } from "../area-chart";
import { Series } from "../chart-controller";
import { timepointToString } from "../utils";

jest.mock("lightweight-charts", () => ({ createChart: jest.fn() }));

it("updates styling without resending unchanged data", () => {
  const setData = jest.fn();
  const applyOptions = jest.fn();
  (createChart as jest.Mock).mockReturnValue({
    timeScale: () => ({ fitContent: jest.fn() }),
    subscribeCrosshairMove: jest.fn(),
    addAreaSeries: () => ({ setData, applyOptions }),
  });
  const series: Series = {
    type: "Area",
    options: {},
    data: [{ time: "2025-01-01", value: 10 }],
  };
  const chart = new AreaChartController({
    container: document.createElement("div"),
    options: {},
    series: [series],
  });
  chart.applyOptions({ series: [{ ...series, options: { lineWidth: 2 } }] });
  expect(applyOptions).toHaveBeenCalledWith({ lineWidth: 2 });
  expect(setData).toHaveBeenCalledTimes(1);
  const updated = { ...series, data: [...series.data] };
  chart.applyOptions({ series: [updated] });
  chart.applyOptions({ series: [updated] });
  expect(setData).toHaveBeenCalledTimes(2);
});

it("separates time labels by locale and options", () => {
  const time = "2025-01-01";
  expect(timepointToString(time, { month: "long" }, "en-US")).toBe("January");
  expect(timepointToString(time, { month: "long" }, "fr-FR")).toBe("janvier");
  expect(timepointToString(time, { year: "numeric" }, "en-US")).toBe("2025");
});
