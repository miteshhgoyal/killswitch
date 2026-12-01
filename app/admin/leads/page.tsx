import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export default async function AdminHome() {
  try {
    await requireAdmin();
  } catch {
    redirect("/admin/login");
  }
  redirect("/admin/killswitch");
}
