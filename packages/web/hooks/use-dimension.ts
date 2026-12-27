import { useState } from "react";
import { useIsomorphicLayoutEffect } from "react-use";

type UseDimensionRect = Pick<
  DOMRectReadOnly,
  "x" | "y" | "top" | "left" | "right" | "bottom" | "height" | "width"
>;
type UseDimensionRef<E extends Element = Element> = (element: E) => void;
type UseDimensionResult<E extends Element = Element> = [
  UseDimensionRef<E>,
  UseDimensionRect,
];

const defaultState: UseDimensionRect = {
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  top: 0,
  left: 0,
  bottom: 0,
  right: 0,
};

export function useDimension<
  E extends Element = Element,
>(): UseDimensionResult<E> {
  const [element, ref] = useState<E | null>(null);
  const [rect, setRect] = useState<UseDimensionRect>(defaultState);

  useIsomorphicLayoutEffect(() => {
    if (!element) return;
    let previous: DOMRect | undefined;
    const measure = () => {
      const next = element.getBoundingClientRect();
      if (previous?.width === next.width && previous.height === next.height)
        return;
      previous = next;
      const { x, y, width, height, top, left, right, bottom } = next;
      setRect({ x, y, width, height, top, left, right, bottom });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element, { box: "border-box" });
    return () => observer.disconnect();
  }, [element]);

  return [ref, rect];
}
