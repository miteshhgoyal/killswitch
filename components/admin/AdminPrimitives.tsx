"use client";

import {
  forwardRef,
  useId,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";

/* ─────────────────────────── Button ─────────────────────────────────────── */
export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  icon?: ReactNode;
}

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  icon,
  children,
  className = "",
  disabled,
  ...props
}: ButtonProps) {
  const base =
    "inline-flex items-center justify-center gap-2 whitespace-nowrap font-medium transition duration-150 active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2";

  const sizes = {
    sm: "h-8.5 rounded-md px-3 text-xs",
    md: "h-10 rounded-lg px-4 text-xs font-semibold",
    lg: "h-11 rounded-lg px-5 text-sm font-semibold",
  };

  const variants = {
    primary:
      "bg-primary text-primary-foreground shadow-sm hover:bg-primary-bright",
    secondary:
      "border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#0F1420] text-slate-900 dark:text-white hover:bg-slate-50 dark:hover:bg-white/[0.05] shadow-xs",
    danger:
      "bg-red-600 text-white hover:bg-red-700 shadow-xs",
    ghost:
      "text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/[0.05] hover:text-slate-900 dark:hover:text-white",
  };

  return (
    <button
      disabled={disabled || loading}
      aria-busy={loading}
      className={`${base} ${sizes[size]} ${variants[variant]} ${className}`}
      {...props}
    >
      {loading ? (
        <span aria-hidden="true" className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
      ) : (
        icon
      )}
      {children}
    </button>
  );
}

/* ─────────────────────────── Badge ──────────────────────────────────────── */
export type BadgeVariant = "primary" | "success" | "danger" | "warning" | "neutral";

export function Badge({
  variant = "primary",
  children,
  className = "",
}: {
  variant?: BadgeVariant;
  children: ReactNode;
  className?: string;
}) {
  const variants = {
    primary: "bg-primary/10 text-primary border border-primary/20",
    success: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20",
    danger: "bg-red-500/10 text-red-600 border border-red-500/20",
    warning: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20",
    neutral: "bg-slate-100 dark:bg-white/[0.05] text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-white/[0.08]",
  };

  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider ${variants[variant]} ${className}`}>
      {children}
    </span>
  );
}

/* ─────────────────────────── Card ───────────────────────────────────────── */
export function Card({
  children,
  className = "",
  onClick,
}: {
  children: ReactNode;
  className?: string;
  onClick?: () => void;
}) {
  return (
    <div
      onClick={onClick}
      className={`rounded-xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#0F1420] p-6 shadow-sm ${className}`}
    >
      {children}
    </div>
  );
}

/* ─────────────────────────── PageHeader ─────────────────────────────────── */
export function PageHeader({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
      <div>
        <h1 className="font-heading text-xl sm:text-2xl font-bold tracking-tight text-textDark dark:text-white">
          {title}
        </h1>
        {description && <p className="mt-1 text-xs text-textMutedLight dark:text-textMutedDark">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-3">{children}</div>}
    </div>
  );
}

/* ─────────────────────────── Form Field & Inputs ────────────────────────── */
export function Field({
  label,
  hint,
  error,
  required,
  children,
}: {
  label?: string;
  hint?: string;
  error?: string;
  required?: boolean;
  children: ReactNode;
}) {
  const errId = useId();
  return (
    <div className="space-y-1.5">
      {label && (
        <div className="flex items-center justify-between">
          <label className="text-xs font-semibold text-textDark dark:text-white">
            {label}
            {required && <span className="ml-1 text-danger">*</span>}
          </label>
          {hint && <span className="text-[11px] text-textMutedLight dark:text-textMutedDark">{hint}</span>}
        </div>
      )}
      {children}
      {error && (
        <p id={errId} role="alert" className="text-xs font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className = "", ...props }, ref) => {
    return (
      <input
        ref={ref}
        className={`h-10 w-full rounded-lg border border-slate-300 dark:border-white/15 bg-white dark:bg-black/60 px-3 text-xs text-slate-900 dark:text-white outline-none transition placeholder:text-slate-400 focus-visible:border-primary focus-visible:ring-1 focus-visible:ring-primary disabled:opacity-50 ${className}`}
        {...props}
      />
    );
  }
);
Input.displayName = "Input";

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className = "", ...props }, ref) => {
    return (
      <textarea
        ref={ref}
        className={`w-full rounded-lg border border-slate-300 dark:border-white/15 bg-white dark:bg-black/60 p-3 text-xs text-slate-900 dark:text-white outline-none transition placeholder:text-slate-400 focus-visible:border-primary focus-visible:ring-1 focus-visible:ring-primary disabled:opacity-50 ${className}`}
        {...props}
      />
    );
  }
);
Textarea.displayName = "Textarea";
