"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Card } from "@/components/admin/AdminPrimitives";
import { useToast } from "@/components/admin/Toast";
import type { CoursePaymentConfig } from "@/lib/payment-config";
import {
  DEFAULT_THEME_COLOR,
  PALETTE_STEPS,
  buildThemeCss,
  contrastRatio,
  generatePalette,
  getForeground,
  isValidHex,
  normalizeHex,
} from "@/lib/theme-color";
import {
  Settings,
  Sparkles,
  Save,
  Tag,
  ExternalLink,
  CheckCircle,
  HelpCircle,
  Palette,
  RotateCcw,
  AlertTriangle,
} from "lucide-react";

const initialFormState: CoursePaymentConfig = {
  paymentUrl: "",
  showCoupon: false,
  couponCode: "",
  couponText: "Special Discount Code:",
  passCouponInUrl: true,
};

const PRESET_COLORS = [
  "#7c3aed",
  "#2563eb",
  "#0284c7",
  "#0d9488",
  "#16a34a",
  "#ea580c",
  "#dc2626",
  "#db2777",
];

const PREVIEW_STYLE_ID = "theme-preview";

function applyThemePreview(hex: string) {
  if (typeof document === "undefined" || !isValidHex(hex)) return;
  let el = document.getElementById(PREVIEW_STYLE_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = PREVIEW_STYLE_ID;
    document.head.appendChild(el);
  }
  el.textContent = buildThemeCss(hex);
}

function removeThemePreview() {
  if (typeof document === "undefined") return;
  document.getElementById(PREVIEW_STYLE_ID)?.remove();
}

/** Make the saved colour the page's base theme so it survives leaving Settings without a reload. */
function commitThemeToPage(hex: string) {
  if (typeof document === "undefined" || !isValidHex(hex)) return;
  const base = document.getElementById("theme-color");
  if (base) base.textContent = buildThemeCss(hex);
}

export default function AdminSettingsPage() {
  const { showToast } = useToast();
  const [config, setConfig] = useState<CoursePaymentConfig>(initialFormState);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [themeColor, setThemeColor] = useState(DEFAULT_THEME_COLOR);
  const [hexInput, setHexInput] = useState(DEFAULT_THEME_COLOR);
  const savedThemeColorRef = useRef(DEFAULT_THEME_COLOR);

  // Remove the live preview when leaving the page (saved colour is committed separately).
  useEffect(() => removeThemePreview, []);

  useEffect(() => {
    async function loadConfig() {
      try {
        const res = await fetch("/api/admin/config");
        if (!res.ok) throw new Error("Failed to load configs");
        const json = await res.json();
        if (json.ok && json.data?.default) {
          setConfig(json.data.default);
        }
        if (json.ok && isValidHex(json.themeColor)) {
          const stored = normalizeHex(json.themeColor);
          savedThemeColorRef.current = stored;
          setThemeColor(stored);
          setHexInput(stored);
        }
      } catch (err) {
        console.error("Config fetch error:", err);
        showToast("Unable to load settings from server.", "error");
      } finally {
        setLoading(false);
      }
    }
    loadConfig();
  }, [showToast]);

  const updateConfig = <K extends keyof CoursePaymentConfig>(
    field: K,
    value: CoursePaymentConfig[K]
  ) => {
    setSavedSuccess(false);
    setConfig((prev) => ({ ...prev, [field]: value }));
  };

  const updateThemeColor = (hex: string) => {
    setHexInput(hex);
    if (!isValidHex(hex)) return;
    const normalized = normalizeHex(hex);
    setSavedSuccess(false);
    setThemeColor(normalized);
    applyThemePreview(normalized);
  };

  const palette = generatePalette(themeColor);
  const foreground = getForeground(themeColor);
  const bestContrast = contrastRatio(themeColor, foreground);
  const lowContrast = bestContrast < 4.5;

  const handleSave = async (e: React.SyntheticEvent) => {
    e.preventDefault();

    setSaving(true);
    setSavedSuccess(false);

    try {
      const res = await fetch("/api/admin/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paymentConfigs: { default: config }, themeColor }),
      });

      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.message || "Failed to update configuration");
      }

      savedThemeColorRef.current = themeColor;
      commitThemeToPage(themeColor);
      setSavedSuccess(true);
      showToast("Settings have been saved.", "success");
    } catch (err) {
      // Revert the live preview to the last saved colour
      const saved = savedThemeColorRef.current;
      setThemeColor(saved);
      setHexInput(saved);
      removeThemePreview();
      const message = err instanceof Error ? err.message : "Server error while saving settings.";
      showToast(message, "error");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="p-6 sm:p-8 flex items-center justify-center min-h-[400px]">
        <div className="flex items-center gap-3 text-sm text-slate-500">
          <span className="size-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <span>Loading configuration...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 sm:p-8 max-w-5xl mx-auto space-y-8">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 dark:border-white/[0.08] pb-6">
        <div>
          <div className="flex items-center gap-2">
            <Settings className="size-5 text-primary dark:text-primary-bright" />
            <h1 className="font-heading text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Registration Settings
            </h1>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Configure the optional post-registration redirect URL and promotional coupon.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {savedSuccess && (
            <span className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400 font-medium">
              <CheckCircle className="size-4" />
              <span>Saved</span>
            </span>
          )}
          <Button
            type="button"
            onClick={handleSave}
            loading={saving}
            icon={<Save className="size-4" />}
          >
            Save Settings
          </Button>
        </div>
      </div>

      <form onSubmit={handleSave} className="space-y-6">
        {/* Brand Color */}
        <Card className="p-6 space-y-6 border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#0F1420]">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg text-primary bg-primary/10 dark:text-primary-bright dark:bg-primary/20">
                <Palette className="size-5" />
              </div>
              <div>
                <h2 className="font-heading text-base font-bold text-slate-900 dark:text-white">
                  Brand color
                </h2>
                <span className="mt-0.5 block text-[11px] text-slate-500 dark:text-slate-400">
                  One primary color for the landing page and admin. All shades are generated automatically.
                </span>
              </div>
            </div>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => updateThemeColor(DEFAULT_THEME_COLOR)}
              icon={<RotateCcw className="size-3.5" />}
            >
              Reset to default
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <input
              type="color"
              aria-label="Pick brand color"
              value={themeColor}
              onChange={(e) => updateThemeColor(e.target.value)}
              className="h-10 w-14 cursor-pointer rounded-lg border border-slate-300 dark:border-white/[0.12] bg-white dark:bg-black/30 p-1"
            />
            <input
              type="text"
              aria-label="Brand color hex value"
              value={hexInput}
              onChange={(e) => {
                const raw = e.target.value.trim();
                updateThemeColor(raw.startsWith("#") ? raw : `#${raw}`);
              }}
              maxLength={7}
              placeholder="#7c3aed"
              className={`w-28 h-10 px-3 rounded-lg border bg-white dark:bg-black/30 text-xs font-mono text-slate-900 dark:text-white outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 ${
                isValidHex(hexInput) ? "border-slate-300 dark:border-white/[0.12]" : "border-red-500"
              }`}
            />
            <div className="flex flex-wrap items-center gap-2">
              {PRESET_COLORS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  title={preset}
                  aria-label={`Use ${preset}`}
                  onClick={() => updateThemeColor(preset)}
                  style={{ backgroundColor: preset }}
                  className={`size-7 rounded-full border-2 transition ${
                    themeColor === preset ? "border-slate-900 dark:border-white scale-110" : "border-transparent"
                  }`}
                />
              ))}
            </div>
          </div>

          {!isValidHex(hexInput) && (
            <p className="text-[11px] text-red-600 dark:text-red-400">
              Enter a 6-digit hex color like #7c3aed.
            </p>
          )}

          {lowContrast && (
            <p className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-400">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span>
                Low contrast: text on buttons in this color may be hard to read ({bestContrast.toFixed(1)}:1, 4.5:1 recommended).
              </span>
            </p>
          )}

          {/* Generated shades */}
          <div className="grid grid-cols-11 overflow-hidden rounded-lg border border-slate-200 dark:border-white/[0.08]">
            {PALETTE_STEPS.map((step) => (
              <div key={step} className="flex flex-col items-center">
                <div className="h-10 w-full" style={{ backgroundColor: palette[step] }} />
                <span className="py-1 text-[10px] font-mono text-slate-500 dark:text-slate-400">{step}</span>
              </div>
            ))}
          </div>

          {/* Light & dark samples */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {(["light", "dark"] as const).map((mode) => (
              <div
                key={mode}
                className={`${mode === "dark" ? "dark bg-[#080B11]" : "bg-[#F8FAFC]"} rounded-xl border border-slate-200 dark:border-white/[0.08] p-4 space-y-3`}
              >
                <span className={`block text-[11px] font-semibold uppercase tracking-wider ${mode === "dark" ? "text-slate-400" : "text-slate-500"}`}>
                  {mode === "dark" ? "Dark" : "Light"}
                </span>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="osa-btn-primary">Apply Now</span>
                  <span className="inline-flex items-center rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-[11px] font-semibold text-primary dark:text-primary-bright">
                    Badge
                  </span>
                  <span className="text-sm font-semibold text-primary dark:text-primary-bright">Link text</span>
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card className="p-6 space-y-6 border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#0F1420]">
          {/* Header */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg text-primary bg-primary/10 dark:text-primary-bright dark:bg-primary/20">
                <Sparkles className="size-5" />
              </div>
              <div>
                <h2 className="font-heading text-base font-bold text-slate-900 dark:text-white">
                  Free Class Registration
                </h2>
                <span className="mt-0.5 block font-mono text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  Landing page: /
                </span>
              </div>
            </div>

            <a
              href="/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-primary dark:hover:text-primary-bright transition"
            >
              <span>Preview Form</span>
              <ExternalLink className="size-3.5" />
            </a>
          </div>

          {/* Redirect URL Input */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
              Redirect URL after registration
            </label>
            <input
              type="url"
              value={config.paymentUrl}
              onChange={(e) => updateConfig("paymentUrl", e.target.value)}
              placeholder="e.g. https://chat.whatsapp.com/XXXXX or a webinar link"
              className="w-full h-10 px-3.5 rounded-lg border border-slate-300 dark:border-white/[0.12] bg-white dark:bg-black/30 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 transition outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 font-mono"
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
              <HelpCircle className="size-3 shrink-0" />
              <span>
                When set, people who register are instantly redirected to this link.
                Leave empty to show the normal confirmation screen instead.
              </span>
            </p>
          </div>

          {/* Promotional Coupon Section */}
          <div className="pt-2 border-t border-slate-100 dark:border-white/[0.05] space-y-4">
            <label className="flex items-center gap-3 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={config.showCoupon}
                onChange={(e) => updateConfig("showCoupon", e.target.checked)}
                className="size-4 rounded border-slate-300 text-primary focus:ring-primary accent-primary cursor-pointer"
              />
              <div className="flex items-center gap-2">
                <Tag className="size-4 text-emerald-600 dark:text-emerald-400" />
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Display Promotional Coupon near Submit Button
                </span>
              </div>
            </label>

            {config.showCoupon && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200 dark:border-white/[0.06]">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Coupon Code
                  </label>
                  <input
                    type="text"
                    value={config.couponCode}
                    onChange={(e) => updateConfig("couponCode", e.target.value.toUpperCase().trim())}
                    placeholder="e.g. PRO50"
                    maxLength={20}
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-white/[0.12] bg-white dark:bg-black/30 text-xs font-mono font-bold tracking-wider text-emerald-700 dark:text-emerald-400 placeholder:text-slate-400 uppercase outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Display Label
                  </label>
                  <input
                    type="text"
                    value={config.couponText}
                    onChange={(e) => updateConfig("couponText", e.target.value)}
                    placeholder="e.g. Special Discount Available:"
                    maxLength={50}
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-white/[0.12] bg-white dark:bg-black/30 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div className="sm:col-span-2 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={config.passCouponInUrl}
                      onChange={(e) => updateConfig("passCouponInUrl", e.target.checked)}
                      className="size-3.5 rounded border-slate-300 text-primary focus:ring-primary accent-primary cursor-pointer"
                    />
                    <span className="text-xs text-slate-600 dark:text-slate-400">
                      Automatically append coupon to redirect URL (<code className="font-mono text-[11px] text-slate-700 dark:text-slate-300">?coupon={config.couponCode || "CODE"}</code>)
                    </span>
                  </label>
                </div>
              </div>
            )}
          </div>
        </Card>

        {/* Bottom Save Button */}
        <div className="pt-4 flex items-center justify-end gap-3">
          <Button
            type="submit"
            loading={saving}
            size="lg"
            icon={<Save className="size-4" />}
          >
            Save Settings
          </Button>
        </div>
      </form>
    </div>
  );
}
