import { retiredPublicRoute } from "@/lib/retired";

/** Retired public lead-capture endpoint (see lib/retired.ts). */
export async function POST(): Promise<Response> {
  return retiredPublicRoute();
}
