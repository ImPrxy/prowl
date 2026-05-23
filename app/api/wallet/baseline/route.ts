import { NextResponse } from "next/server";
import { getSupabaseAdminClient } from "@/lib/supabaseAdmin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const wallet = searchParams.get("wallet");
  const timeframe = searchParams.get("timeframe") ?? "30d";

  if (!wallet) {
    return NextResponse.json(
      { error: "Missing required query parameter: wallet" },
      { status: 400 }
    );
  }

  try {
    const supabase = getSupabaseAdminClient();
    const { data, error } = await supabase
      .from("wallet_baselines")
      .select(
        "wallet_address, timeframe, computed_at, trades_count, winrate_pct, inferred_archetype"
      )
      .eq("wallet_address", wallet)
      .eq("timeframe", timeframe)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    if (!data) {
      return NextResponse.json({
        wallet,
        timeframe,
        computed_at: null,
        trades_count: null,
        winrate_pct: null,
        inferred_archetype: null
      });
    }

    return NextResponse.json(data);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
