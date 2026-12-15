import { act, renderHook } from "@testing-library/react";

import { useDimension } from "../use-dimension";

it("measures on attachment and size changes only, with a stable ref", () => {
  const original = window.ResizeObserver;
  let notify!: () => void;
  const disconnect = jest.fn();
  const observe = jest.fn();
  window.ResizeObserver = jest.fn().mockImplementation((callback) => {
    notify = callback;
    return { observe, disconnect };
  });
  try {
    const element = document.createElement("div");
    const measure = jest
      .spyOn(element, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(3, 4, 100, 20));
    const render = jest.fn(() => useDimension<HTMLDivElement>());
    const { result, unmount } = renderHook(render);
    const [ref] = result.current;
    act(() => ref(element));
    expect(observe).toHaveBeenCalledWith(element, { box: "border-box" });
    expect(result.current[1]).toMatchObject({
      width: 100,
      height: 20,
      top: 4,
      left: 3,
    });
    render.mockClear();
    measure.mockClear();
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    expect(measure).not.toHaveBeenCalled();
    act(notify);
    expect(render).not.toHaveBeenCalled();
    measure.mockReturnValue(new DOMRect(3, 4, 100, 40));
    act(notify);
    expect(result.current[1].height).toBe(40);
    expect(result.current[0]).toBe(ref);
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
  } finally {
    window.ResizeObserver = original;
  }
});
