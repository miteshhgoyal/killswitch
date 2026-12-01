"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Lock, Loader2 } from "lucide-react";

export default function AdminLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");

    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });

      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };

      if (res.ok && data.ok) {
        router.push("/admin");
        router.refresh();
      } else {
        if (res.status === 429) {
          setError(data.message ?? "Too many login attempts. Please try again later.");
        } else {
          setError(data.message ?? "Invalid administrator email or password.");
        }
      }
    } catch {
      setError("Network connection error. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative min-h-screen flex items-center justify-center bg-[#080B11] p-4 selection:bg-primary/30">
      {/* Background Radial Glow */}
      <div
        className="pointer-events-none absolute -top-40 left-1/2 -translate-x-1/2 size-[500px] rounded-full bg-primary/15 blur-[140px]"
        aria-hidden="true"
      />

      <div className="relative w-full max-w-sm rounded-2xl border border-white/[0.08] bg-[#0F1420] p-8 shadow-2xl text-white">
        {/* Brand Logo */}
        <div className="flex justify-center mb-6">
        </div>

        <div className="text-center mb-6">
          <h1 className="font-heading text-lg font-bold tracking-tight text-white">
            Lead Management Console
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            Sign in with administrator credentials.
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-5 rounded-lg border border-red-500/30 bg-red-950/40 p-3 text-xs text-red-300"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5" htmlFor="admin-email">
              Administrator Email
            </label>
            <input
              id="admin-email"
              type="email"
              required
              autoComplete="email"
              placeholder="credentials"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full h-11 px-3.5 rounded-lg border border-white/15 bg-black/60 text-sm text-white placeholder:text-slate-500 outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5" htmlFor="admin-pass">
              Password
            </label>
            <input
              id="admin-pass"
              type="password"
              required
              autoComplete="current-password"
              placeholder="••••••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full h-11 px-3.5 rounded-lg border border-white/15 bg-black/60 text-sm text-white placeholder:text-slate-500 outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full h-11 rounded-lg bg-primary hover:bg-primary-bright text-primary-foreground font-semibold text-sm shadow-md shadow-primary/25 transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {busy ? (
              <>
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                <span>Verifying...</span>
              </>
            ) : (
              <>
                <span>Sign In to Console</span>
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </>
            )}
          </button>
        </form>

        <div className="mt-6 pt-4 border-t border-white/[0.08] flex items-center justify-center gap-1.5 text-[11px] text-slate-400">
          <Lock className="size-3 text-slate-400" aria-hidden="true" />
          <span>Stateless JWT Session · Encrypted Scrypt Auth</span>
        </div>
      </div>
    </div>
  );
}
