import { render } from "@testing-library/react";
import { createChart } from "lightweight-charts";

import { AreaChartController } from "../area-chart";
import { Chart } from "../chart";
import { Series } from "../chart-controller";

jest.mock("~/config/fonts", () => ({
  inter: { style: { fontFamily: "test" } },
}));
jest.mock("lightweight-charts", () => ({
  createChart: jest.fn(),
  ColorType: { Solid: "solid" },
  LineStyle: { Solid: 0 },
}));

it("checks the series once per update and resizes only on window resize", () => {
  const applyOptions = jest.fn();
  const fitContent = jest.fn();
  const remove = jest.fn();
  (createChart as jest.Mock).mockReturnValue({
    timeScale: () => ({ fitContent }),
    subscribeCrosshairMove: jest.fn(),
    unsubscribeCrosshairMove: jest.fn(),
    addAreaSeries: () => ({ setData: jest.fn(), applyOptions: jest.fn() }),
    applyOptions,
    remove,
  });
  const data = [{ time: new Date().toISOString(), value: 1 }];
  const scan = jest.spyOn(data, "every");
  const series: Series[] = [{ type: "Area", data, options: {} }];
  const { rerender, unmount } = render(
    <Chart Controller={AreaChartController} series={series} />
  );
  const tick = (createChart as jest.Mock).mock.calls[0][1].timeScale
    .tickMarkFormatter;
  tick(data[0].time);
  tick(data[0].time);
  rerender(
    <Chart
      Controller={AreaChartController}
      series={series}
      onDataPointHover={jest.fn()}
    />
  );
  expect(scan).toHaveBeenCalledTimes(1);
  expect(applyOptions).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("resize"));
  expect(applyOptions).toHaveBeenCalledTimes(1);
  unmount();
  window.dispatchEvent(new Event("resize"));
  expect(applyOptions).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(1);
});
