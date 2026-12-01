import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/admin-auth";
import { KillSwitchConsole } from "@/components/killswitch/KillSwitchConsole";

export const metadata: Metadata = { title: "Integration Kill Switch" };
export const dynamic = "force-dynamic";

export default async function KillSwitchPage() {
  // Re-check the session on the server for this page (not only in the layout / proxy).
  try {
    await requireAdmin();
  } catch {
    redirect("/admin/login?from=/admin/killswitch");
  }
  return <KillSwitchConsole />;
}
