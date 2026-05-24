import { NextResponse } from "next/server";
import { runBaselineRefresh } from "@/lib/baselineRefresh";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const { searchParams } = new URL(request.url);
  const wallet = searchParams.get("wallet");

  if (!wallet) {
    return NextResponse.json(
      { error: "Missing required query parameter: wallet" },
      { status: 400 }
    );
  }

  try {
    const result = await runBaselineRefresh(wallet);
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error(`[baseline/refresh] error wallet=${wallet}:`, err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// GET mirrors POST for convenience (manual testing).
export async function GET(request: Request) {
  return POST(request);
}
