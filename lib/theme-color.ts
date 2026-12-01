/**
 * Brand colour utilities. Pure functions, no dependencies, safe on server and client.
 * Palette generation happens in OKLCH so shades stay perceptually even.
 */

export const DEFAULT_THEME_COLOR = "#7c3aed";

export const PALETTE_STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
export type PaletteStep = (typeof PALETTE_STEPS)[number];
export type Palette = Record<PaletteStep, string>;

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidHex(value: unknown): value is string {
  return typeof value === "string" && HEX_RE.test(value);
}

export function normalizeHex(hex: string): string {
  return hex.toLowerCase();
}

type RGB = [number, number, number]; // 0..1 sRGB (gamma encoded)

function clamp01(n: number): number {
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}

function hexToRgb(hex: string): RGB {
  const h = hex.slice(1);
  return [
    parseInt(h.slice(0, 2), 16) / 255,
    parseInt(h.slice(2, 4), 16) / 255,
    parseInt(h.slice(4, 6), 16) / 255,
  ];
}

function rgbToHex([r, g, b]: RGB): string {
  const to = (v: number) => Math.round(clamp01(v) * 255).toString(16).padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`;
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(Math.max(c, 0), 1 / 2.4) - 0.055;
}

/** OKLab / OKLCH conversion (Björn Ottosson). */
function rgbToOklch(rgb: RGB): { l: number; c: number; h: number } {
  const [r, g, b] = rgb.map(srgbToLinear);
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const c = Math.sqrt(A * A + B * B);
  const h = c < 1e-6 ? 0 : Math.atan2(B, A);
  return { l: L, c: c < 1e-6 ? 0 : c, h };
}

/** Returns linear-light RGB (may be out of gamut). */
function oklchToLinearRgb(l: number, c: number, h: number): RGB {
  const A = c * Math.cos(h);
  const B = c * Math.sin(h);
  const l_ = l + 0.3963377774 * A + 0.2158037573 * B;
  const m_ = l - 0.1055613458 * A - 0.0638541728 * B;
  const s_ = l - 0.0894841775 * A - 1.291485548 * B;
  const L = l_ * l_ * l_;
  const M = m_ * m_ * m_;
  const S = s_ * s_ * s_;
  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ];
}

function inGamut(rgb: RGB): boolean {
  const e = 1e-4;
  return rgb.every((v) => v >= -e && v <= 1 + e);
}

/** OKLCH -> hex, reducing chroma (binary search) until the colour fits sRGB. */
function oklchToHex(l: number, c: number, h: number): string {
  let lin = oklchToLinearRgb(l, c, h);
  if (!inGamut(lin)) {
    let lo = 0;
    let hi = c;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinearRgb(l, mid, h))) lo = mid;
      else hi = mid;
    }
    lin = oklchToLinearRgb(l, lo, h);
  }
  return rgbToHex(lin.map(linearToSrgb) as RGB);
}

// Evenly stepped target lightness and a chroma curve that eases off at the extremes.
const LIGHTNESS: Record<PaletteStep, number> = {
  50: 0.975, 100: 0.94, 200: 0.885, 300: 0.81, 400: 0.725, 500: 0.64,
  600: 0.56, 700: 0.48, 800: 0.40, 900: 0.33, 950: 0.25,
};
const CHROMA_SCALE: Record<PaletteStep, number> = {
  50: 0.18, 100: 0.32, 200: 0.55, 300: 0.78, 400: 0.93, 500: 1,
  600: 1, 700: 0.92, 800: 0.8, 900: 0.66, 950: 0.52,
};

export function generatePalette(hex: string): Palette {
  const base = isValidHex(hex) ? normalizeHex(hex) : DEFAULT_THEME_COLOR;
  const { c, h } = rgbToOklch(hexToRgb(base));
  const out = {} as Palette;
  for (const step of PALETTE_STEPS) {
    out[step] = oklchToHex(LIGHTNESS[step], c * CHROMA_SCALE[step], h);
  }
  return out;
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(srgbToLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

export const FOREGROUND_LIGHT = "#ffffff";
export const FOREGROUND_DARK = "#0f172a";

/** White or near-black, whichever has the higher WCAG contrast against `hex`. */
export function getForeground(hex: string): string {
  const base = isValidHex(hex) ? hex : DEFAULT_THEME_COLOR;
  return contrastRatio(base, FOREGROUND_LIGHT) >= contrastRatio(base, FOREGROUND_DARK)
    ? FOREGROUND_LIGHT
    : FOREGROUND_DARK;
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex).map((v) => Math.round(v * 255));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Index of the palette step whose lightness is closest to the base colour. */
function nearestStepIndex(hex: string): number {
  const { l } = rgbToOklch(hexToRgb(hex));
  let best = 0;
  let bestDiff = Infinity;
  PALETTE_STEPS.forEach((step, i) => {
    const d = Math.abs(LIGHTNESS[step] - l);
    if (d < bestDiff) {
      bestDiff = d;
      best = i;
    }
  });
  return best;
}

/**
 * Builds the `:root` and `.dark` CSS blocks for a brand colour.
 * Invalid input falls back to the default colour, so the output is always safe to inline.
 */
export function buildThemeCss(hex: string): string {
  const base = isValidHex(hex) ? normalizeHex(hex) : DEFAULT_THEME_COLOR;
  const p = generatePalette(base);
  const idx = nearestStepIndex(base);
  const lighter = (n: number) => p[PALETTE_STEPS[Math.max(0, idx - n)]];
  const fg = getForeground(base);

  const shades = PALETTE_STEPS.map((s) => `--primary-${s}:${p[s]};`).join("");

  // Light mode: hover one step lighter than the base.
  const bright = idx > 0 ? lighter(1) : p[200];
  // Dark mode: accents a little lighter so they read on dark surfaces.
  const darkBright = idx > 2 ? lighter(2) : p[300];

  const root =
    `:root{--primary:${base};--primary-bright:${bright};--primary-tint:${rgba(base, 0.12)};` +
    `--primary-foreground:${fg};${shades}` +
    `--grad-logo:linear-gradient(135deg, ${p[400]}, ${base});` +
    `--grad-light-glow:radial-gradient(circle at top right, ${p[50]}, #F8FAFC);` +
    `--shadow-button:0 4px 14px ${rgba(base, 0.35)};}`;

  const dark =
    `.dark{--primary-bright:${darkBright};--primary-tint:${rgba(darkBright, 0.18)};}`;

  return root + dark;
}
