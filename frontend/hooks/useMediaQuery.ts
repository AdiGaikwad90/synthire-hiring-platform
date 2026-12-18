"use client";
import { useSyncExternalStore } from "react";

/**
 * Whether a CSS media query matches now, and it follows a resize or a turn of the
 * screen. False on the server and while React takes over the server's page: the
 * browser shows that page first, then React renders again with the browser's value.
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
