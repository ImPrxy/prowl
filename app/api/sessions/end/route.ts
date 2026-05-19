import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { createSupabaseClient } from "../../../supabase-client";

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

function normalizeTradeType(tradeType: string | null | undefined) {
  return tradeType?.toLowerCase() ?? "";
}

export async function POST(request: Request) {
  const { sessionId } = await request.json();

  if (!sessionId) {
    return NextResponse.json({ error: "sessionId is required" }, { status: 400 });
  }

  const supabase = createSupabaseClient();

  const { data: sessionRecord } = await supabase
    .from("sessions")
    .select("started_at")
    .eq("id", sessionId)
    .single();

  const { data: trades } = await supabase
    .from("live_trades")
    .select("*")
    .eq("session_id", sessionId)
    .order("timestamp", { ascending: true });

  let totalPnlSol = 0;
  let winCount = 0;
  let closedPositions = 0;

  const tokenGroups: Record<string, { buys: number; sells: number }> = {};

  trades?.forEach((trade) => {
    const tokenSymbol = trade.token_symbol ?? "UNKNOWN";
    const tradeType = normalizeTradeType(trade.trade_type);
    const solAmount = Number(trade.sol_amount) || 0;

    if (!tokenGroups[tokenSymbol]) {
      tokenGroups[tokenSymbol] = { buys: 0, sells: 0 };
    }

    if (tradeType === "buy") {
      tokenGroups[tokenSymbol].buys += solAmount;
    }

    if (tradeType === "sell") {
      tokenGroups[tokenSymbol].sells += solAmount;
    }
  });

  Object.values(tokenGroups).forEach(({ buys, sells }) => {
    if (sells >= buys * 0.95) {
      const pnl = sells - buys;
      totalPnlSol += pnl;
      if (pnl > 0) {
        winCount++;
      }
      closedPositions++;
    }
  });

  const winRate = closedPositions > 0 ? (winCount / closedPositions) * 100 : 0;
  const tradeCount = trades?.length || 0;
  const sessionStartedAt = sessionRecord?.started_at
    ? new Date(sessionRecord.started_at).toISOString()
    : new Date().toISOString();

  let autoSummary = "";

  try {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error("Missing ANTHROPIC_API_KEY");
    }

    const prompt = `You are Prowl, a trading companion. Write a 2-3 sentence session summary for this trader. Be direct, specific, use their real numbers. Tone: sharp but not harsh.

Session stats:
- Duration: from ${sessionStartedAt}
- Total trades: ${tradeCount}
- Closed positions: ${closedPositions}
- PnL: ${totalPnlSol.toFixed(4)} SOL
- Win rate: ${winRate.toFixed(1)}%
- Tokens traded: ${Object.keys(tokenGroups).join(", ") || "none"}

Write 2-3 sentences max. No bullet points. Reference the actual numbers.`;

    const response = await anthropic.messages.create({
      model: "claude-sonnet-4-5",
      max_tokens: 200,
      messages: [{ role: "user", content: prompt }]
    });

    autoSummary =
      response.content[0].type === "text" ? response.content[0].text : "";
  } catch {
    autoSummary = `Session complete. ${tradeCount} trades, ${closedPositions} closed positions, ${totalPnlSol.toFixed(4)} SOL ${totalPnlSol >= 0 ? "profit" : "loss"}.`;
  }

  const { data, error } = await supabase
    .from("sessions")
    .update({
      status: "ended",
      ended_at: new Date().toISOString(),
      total_pnl_sol: totalPnlSol,
      trade_count: tradeCount,
      win_count: winCount,
      win_rate: winRate,
      auto_summary: autoSummary
    })
    .eq("id", sessionId)
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error }, { status: 500 });
  }

  return NextResponse.json({ session: data, summary: autoSummary });
}
