import type { Metadata } from "next";
import { Manrope, DM_Sans } from "next/font/google";
import "./globals.css";
import { THEME_BOOT_SCRIPT } from "@/components/theme-mode";
import { buildThemeCss, isValidHex, DEFAULT_THEME_COLOR } from "@/lib/theme-color";
import { getCachedThemeColor } from "@/lib/theme-server";

const manrope = Manrope({
  subsets: ["latin"],
  weight: ["600", "700", "800"],
  variable: "--font-manrope",
  display: "swap",
});

const dmSans = DM_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-dm-sans",
  display: "swap",
});

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://simpleadmin.com";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  alternates: { canonical: "/" },
  title: {
    default: "Simple Admin - Live Trading Guidance & Masterclass",
    template: "%s | Simple Admin",
  },
  description:
    "Master institutional price action, asymmetric risk management, and live chart execution with Simple Admin. Apply for programme guidance.",
  openGraph: {
    title: "Simple Admin - Live Trading Guidance",
    description:
      "Master institutional price action, asymmetric risk management, and live chart execution with Simple Admin.",
    type: "website",
    url: SITE_URL,
    siteName: "Simple Admin",
  },
  twitter: {
    card: "summary_large_image",
    title: "Simple Admin - Live Trading Guidance",
    description:
      "Master institutional price action, asymmetric risk management, and live chart execution with Simple Admin.",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const storedColor = await getCachedThemeColor();
  const themeCss = buildThemeCss(isValidHex(storedColor) ? storedColor : DEFAULT_THEME_COLOR);

  return (
    <html
      lang="en-GB"
      suppressHydrationWarning
      className={`${manrope.variable} ${dmSans.variable} h-full antialiased`}
    >
      <head>
        {/* Zero-flash admin theme initializer (does not affect public page) */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        {/* Brand colour from admin settings (server-rendered, no flash) */}
        <style id="theme-color" dangerouslySetInnerHTML={{ __html: themeCss }} />
      </head>
      <body className="min-h-full flex flex-col font-body bg-lightBg text-textDark">
        {children}
      </body>
    </html>
  );
}