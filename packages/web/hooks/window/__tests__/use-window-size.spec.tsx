import { act, renderHook } from "@testing-library/react";

import {
  Breakpoint,
  useIsMobile,
  useWindowSize,
} from "~/hooks/window/use-window-size";

function setViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    writable: true,
    value: height,
  });
}

describe("useWindowSize and useIsMobile", () => {
  beforeEach(() => {
    setViewport(1280, 900);
  });

  it("shares a single window resize listener across multiple consumers and cleans it up", () => {
    const addSpy = jest.spyOn(window, "addEventListener");
    const removeSpy = jest.spyOn(window, "removeEventListener");

    const first = renderHook(() => useWindowSize());
    const second = renderHook(() => useWindowSize(Breakpoint.lg));
    const third = renderHook(() => useIsMobile());

    const resizeAdds = addSpy.mock.calls.filter(
      ([event]) => event === "resize"
    );
    expect(resizeAdds).toHaveLength(1);

    expect(first.result.current).toEqual({
      width: 1280,
      height: 900,
      isMobile: false,
      isLargeDesktop: false,
      isExtraLargeDesktop: false,
    });
    expect(second.result.current.isMobile).toBe(false);
    expect(third.result.current).toBe(false);

    act(() => {
      setViewport(700, 800);
      window.dispatchEvent(new Event("resize"));
    });

    expect(first.result.current.isMobile).toBe(true);
    expect(second.result.current.isMobile).toBe(true);
    expect(third.result.current).toBe(true);

    first.unmount();
    second.unmount();
    expect(
      removeSpy.mock.calls.filter(([event]) => event === "resize")
    ).toHaveLength(0);

    third.unmount();
    expect(
      removeSpy.mock.calls.filter(([event]) => event === "resize")
    ).toHaveLength(1);

    addSpy.mockRestore();
    removeSpy.mockRestore();
  });

  it("does not re-render useIsMobile consumers on resizes within the same side of the breakpoint", () => {
    let renders = 0;
    const { result, unmount } = renderHook(() => {
      renders += 1;
      return useIsMobile();
    });

    expect(result.current).toBe(false);
    const initialRenders = renders;

    act(() => {
      setViewport(1440, 900);
      window.dispatchEvent(new Event("resize"));
    });
    expect(renders).toBe(initialRenders);

    act(() => {
      setViewport(640, 900);
      window.dispatchEvent(new Event("resize"));
    });
    expect(result.current).toBe(true);
    expect(renders).toBe(initialRenders + 1);

    unmount();
  });
});
