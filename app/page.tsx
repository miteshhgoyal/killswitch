import { redirect } from "next/navigation";

// The public lead-capture landing page is retired; this deployment is the Kill Switch admin.
export const dynamic = "force-dynamic";

export default function Home() {
  redirect("/admin/killswitch");
}
