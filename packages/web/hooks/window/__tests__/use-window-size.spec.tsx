import { act, renderHook } from "@testing-library/react";

import { useIsMobile, useWindowSize } from "~/hooks/window/use-window-size";

it("notifies other subscribers when a render reads the new size before resize", () => {
  const originalWidth = window.innerWidth;
  try {
    Object.assign(window, { innerWidth: 1024 });
    const first = renderHook(() => useWindowSize());
    const second = renderHook(() => useWindowSize());
    const mobile = renderHook(() => useIsMobile());

    Object.assign(window, { innerWidth: 768 });
    first.rerender();
    const snapshot = first.result.current;
    expect(snapshot.width).toBe(768);
    expect(mobile.result.current).toBe(false);

    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(mobile.result.current).toBe(true);
    expect(second.result.current.width).toBe(768);
    expect(first.result.current).toBe(snapshot);
  } finally {
    Object.assign(window, { innerWidth: originalWidth });
  }
});
