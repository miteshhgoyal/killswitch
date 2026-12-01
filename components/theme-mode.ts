"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * Theme mode shared by the public site and admin. Dark is the default: the `dark` class on <html>
 * is set before paint by the inline boot script in app/layout.tsx (no flash). No stored key or
 * system preference is read. React reads the class through useSyncExternalStore: the server
 * snapshot is "dark", so SSR and hydration markup always match.
 */
export const THEME_STORAGE_KEY = "simpleadmin-theme";

export const THEME_BOOT_SCRIPT = `document.documentElement.classList.add('dark');`;

function subscribe(cb: () => void) {
  const ob = new MutationObserver(cb);
  ob.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => ob.disconnect();
}
const read = (): "light" | "dark" => (document.documentElement.classList.contains("dark") ? "dark" : "light");

export function useThemeMode(): { mode: "light" | "dark"; toggle: () => void } {
  const mode = useSyncExternalStore(subscribe, read, () => "dark" as const);
  const toggle = useCallback(() => {
    const next = read() === "dark" ? "light" : "dark";
    document.documentElement.classList.toggle("dark", next === "dark");
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      /* private mode: ignore */
    }
  }, []);
  return { mode, toggle };
}
