import { useSyncExternalStore } from "react";

interface WindowSize {
  width: number;
  height: number;
  isMobile: boolean;
  isLargeDesktop: boolean;
  isExtraLargeDesktop: boolean;
}

/** Should match settings in tailwind.config.js
 *
 *  https://tailwindcss.com/docs/responsive-design
 */
export const enum Breakpoint {
  sm = 640,
  md = 768,
  lg = 1024,
  xlg = 1152,
  xl = 1280,
  xlhalf = 1408,
  xxl = 1536,
  xxxl = 1792,
}

const SERVER_SNAPSHOT: WindowSize = {
  width: 0,
  height: 0,
  isMobile: false,
  isLargeDesktop: false,
  isExtraLargeDesktop: false,
};

const listeners = new Set<() => void>();
const snapshotCache = new Map<number, WindowSize>();
let cachedWidth = -1;
let cachedHeight = -1;

function handleResize() {
  // A render may have already refreshed the cache before the event arrived.
  // Let each subscriber compare its snapshot with the current one.
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== "undefined") {
    window.addEventListener("resize", handleResize);
  }
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener("resize", handleResize);
    }
  };
}

function getClientSnapshot(maxMobileWidth: Breakpoint): WindowSize {
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (width !== cachedWidth || height !== cachedHeight) {
    cachedWidth = width;
    cachedHeight = height;
    snapshotCache.clear();
  }

  let snapshot = snapshotCache.get(maxMobileWidth);
  if (!snapshot) {
    snapshot = {
      width,
      height,
      isMobile: width <= maxMobileWidth,
      isLargeDesktop: width >= Breakpoint.xxl,
      isExtraLargeDesktop: width >= Breakpoint.xxxl,
    };
    snapshotCache.set(maxMobileWidth, snapshot);
  }
  return snapshot;
}

function getServerSnapshot(): WindowSize {
  return SERVER_SNAPSHOT;
}

function getServerBreakpointMatch(): boolean {
  return false;
}

/**
 * Hook into window size, with added check for mobile screen sizes.
 * Shares a single `resize` listener across all consumers via `useSyncExternalStore`.
 *
 * @param maxMobileWidth Min width to be considered mobile screen. Default: 768.
 * @returns '{ width: number, height: number, isMobile: boolean }'
 */
export function useWindowSize(
  maxMobileWidth: Breakpoint = Breakpoint.md
): WindowSize {
  return useSyncExternalStore(
    subscribe,
    () => getClientSnapshot(maxMobileWidth),
    getServerSnapshot
  );
}

/**
 * Subscribes only to whether the viewport is at or below `maxMobileWidth`.
 * Consumers re-render only when crossing the breakpoint, not on every pixel resize.
 */
export function useIsMobile(
  maxMobileWidth: Breakpoint = Breakpoint.md
): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.innerWidth <= maxMobileWidth,
    getServerBreakpointMatch
  );
}

/** Keep desktop-only requests disabled until the client knows the viewport. */
export function useIsDesktop(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.innerWidth > Breakpoint.md,
    getServerBreakpointMatch
  );
}
