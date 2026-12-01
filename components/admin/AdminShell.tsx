"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { ToastProvider } from "./Toast";
import { useThemeMode } from "@/components/theme-mode";
import {
  ShieldAlert,
  LogOut,
  Sun,
  Moon,
  Menu,
  X,
  ExternalLink,
  Settings,
} from "lucide-react";

const navItems = [
  {
    href: "/admin/killswitch",
    label: "Kill Switch",
    icon: ShieldAlert,
  },
  {
    href: "/admin/settings",
    label: "Settings",
    icon: Settings,
  },
];

export function AdminShell({ children, title: _title }: { children: ReactNode; title?: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const { mode, toggle: toggleTheme } = useThemeMode();

  const handleLogout = async () => {
    try {
      await fetch("/api/admin/logout", { method: "POST" });
    } catch {
      // Ignore
    }
    router.push("/admin/login");
    router.refresh();
  };

  const isDark = mode === "dark";

  return (
    <ToastProvider>
      <div className="min-h-screen bg-slate-50 dark:bg-[#080B11] text-slate-900 dark:text-white flex">
        {/* Desktop Sidebar: pinned to the viewport, never scrolls with the page */}
        <aside className="hidden lg:flex w-64 flex-col sticky top-0 h-dvh self-start overflow-hidden border-r border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#0F1420] shrink-0">
          {/* Logo */}
          <div className="h-16 px-6 flex items-center border-b border-slate-200 dark:border-white/[0.08] shrink-0">
            
          </div>

          {/* Navigation Links */}
          <nav className="flex-1 min-h-0 px-3 py-6 space-y-1 overflow-hidden">
            {navItems.map((item) => {
              const active = item.href === "/admin" ? pathname === "/admin" : pathname.startsWith(item.href);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-semibold transition ${
                    active
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/[0.05] hover:text-slate-900 dark:hover:text-white"
                  }`}
                >
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>

          {/* Bottom Actions */}
          <div className="p-4 border-t border-slate-200 dark:border-white/[0.08] space-y-2 shrink-0">
            <Link
              href="/"
              target="_blank"
              className="flex items-center justify-between px-3 py-2 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-primary dark:hover:text-primary-bright transition rounded-lg hover:bg-slate-100 dark:hover:bg-white/[0.05]"
            >
              <span>View Live Form</span>
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </Link>

            <button
              type="button"
              onClick={handleLogout}
              className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition rounded-lg cursor-pointer"
            >
              <LogOut className="size-4" aria-hidden="true" />
              <span>Log out</span>
            </button>
          </div>
        </aside>

        {/* Mobile Header and Drawer */}
        <div className="flex-1 flex flex-col min-w-0">
          <header className="lg:hidden h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#0F1420]">
            <Link href="/admin">
             
            </Link>
            <button
              type="button"
              onClick={() => setMobileOpen(!mobileOpen)}
              className="p-2 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/[0.05]"
              aria-label="Toggle navigation menu"
            >
              {mobileOpen ? <X className="size-5" /> : <Menu className="size-5" />}
            </button>
          </header>

          {mobileOpen && (
            <div className="lg:hidden fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex">
              <div className="w-64 bg-white dark:bg-[#0F1420] h-dvh overflow-hidden p-4 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-white/[0.08]">
                
                    <button
                      type="button"
                      onClick={() => setMobileOpen(false)}
                      className="p-1 rounded-md text-slate-500"
                    >
                      <X className="size-5" />
                    </button>
                  </div>
                  <nav className="mt-4 space-y-1">
                    {navItems.map((item) => {
                      const active = item.href === "/admin" ? pathname === "/admin" : pathname.startsWith(item.href);
                      const Icon = item.icon;
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          onClick={() => setMobileOpen(false)}
                          className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-semibold ${
                            active ? "bg-primary text-primary-foreground" : "text-slate-500 dark:text-slate-400"
                          }`}
                        >
                          <Icon className="size-4" />
                          <span>{item.label}</span>
                        </Link>
                      );
                    })}
                  </nav>
                </div>

                <div className="pt-4 border-t border-slate-200 dark:border-white/[0.08] space-y-2">
                  <button
                    type="button"
                    onClick={toggleTheme}
                    className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-slate-500 cursor-pointer"
                  >
                    <span>Theme</span>
                    {isDark ? <Sun className="size-4 text-amber-400" /> : <Moon className="size-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-red-600 cursor-pointer"
                  >
                    <LogOut className="size-4" />
                    <span>Log out</span>
                  </button>
                </div>
              </div>
              <div className="flex-1" onClick={() => setMobileOpen(false)} />
            </div>
          )}

          {/* Main Content Viewport */}
          <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
            {children}
          </main>
        </div>
      </div>
    </ToastProvider>
  );
}