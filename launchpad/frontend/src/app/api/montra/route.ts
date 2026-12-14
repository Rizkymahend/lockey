import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import { montraMenu, montraMenuForLaunch } from "@/server/montra";

// GET /api/montra: Montra's factory address and its open HYPE launch rows (fee tiers × anti-snipe windows).
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    // ?fresh=1 right before a launch: re-read rows older than a minute
    const menu = req.nextUrl.searchParams.get("fresh") ? await montraMenuForLaunch() : await montraMenu();
    return NextResponse.json(menu, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[api/montra]", (e as Error).message);
    return NextResponse.json({ error: "Could not read Montra from Elysium right now. Try again in a minute." }, { status: 502 });
  }
}
