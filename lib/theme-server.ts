import "server-only";
import { unstable_cache } from "next/cache";
import { getThemeColor } from "./payment-config";
import { DEFAULT_THEME_COLOR, isValidHex } from "./theme-color";

export const THEME_CACHE_TAG = "theme-color";

const readThemeColorCached = unstable_cache(async () => getThemeColor(), ["theme-color"], {
  tags: [THEME_CACHE_TAG],
});

/** Stored brand colour, or the default if nothing is stored or the read fails. */
export async function getCachedThemeColor(): Promise<string> {
  try {
    const color = await readThemeColorCached();
    return isValidHex(color) ? color : DEFAULT_THEME_COLOR;
  } catch {
    return DEFAULT_THEME_COLOR;
  }
}
