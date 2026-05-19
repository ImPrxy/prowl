import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { createSupabaseClient } from "../../../supabase-client";

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

export async function POST(request: Request) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json(
      { error: "Missing ANTHROPIC_API_KEY environment variable" },
      { status: 500 }
    );
  }

  const { walletAddress, tradeStats, journalEntries } = await request.json();

  if (!walletAddress) {
    return NextResponse.json(
      { error: "walletAddress is required" },
      { status: 400 }
    );
  }

  const supabase = createSupabaseClient();

  const { data: existing } = await supabase
    .from("prowl_notes")
    .select("*")
    .eq("wallet_address", walletAddress)
    .single();

  if (existing) {
    const age = Date.now() - new Date(existing.generated_at).getTime();
    if (age < 24 * 60 * 60 * 1000) {
      return NextResponse.json({ notes: existing.content, cached: true });
    }
  }

  const prompt = `You are Prowl, an AI trading companion. Analyse this trader's data and journal entries and write 3-5 specific, personalised observations about their trading patterns. 

Trade data: ${JSON.stringify(tradeStats)}
Journal entries: ${
    journalEntries
      ?.map(
        (e: { created_at: string; content: string }) =>
          `[${e.created_at}]: ${e.content}`
      )
      .join("\n") || "None yet"
  }

Write bullet points only. Each point should be specific, reference real numbers or quotes from their journal, and be genuinely useful. No generic advice. If there are no journal entries, base observations purely on trade data. Keep each point under 2 sentences.`;

  const response = await anthropic.messages.create({
    model: "claude-opus-4-5",
    max_tokens: 512,
    messages: [{ role: "user", content: prompt }]
  });

  const content =
    response.content[0].type === "text" ? response.content[0].text : "";

  await supabase.from("prowl_notes").upsert({
    wallet_address: walletAddress,
    content,
    generated_at: new Date().toISOString()
  });

  return NextResponse.json({ notes: content, cached: false });
}
