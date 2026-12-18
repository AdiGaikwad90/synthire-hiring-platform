"use client";
import { useSyncExternalStore } from "react";

/**
 * Whether a CSS media query matches now, and it follows a resize or a turn of the
 * screen. False on the server. In the browser the first render after the server's
 * page is corrected before it is painted.
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
