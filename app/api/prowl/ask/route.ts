import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

export async function POST(request: Request) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json(
      { error: "Missing ANTHROPIC_API_KEY environment variable" },
      { status: 500 }
    );
  }

  const { messages, walletAddress, tradeStats, journalEntries } =
    await request.json();

  const systemPrompt = `You are Prowl, an AI trading companion for Solana memecoin traders. You are direct, insightful, and speak plainly — no fluff, no filler. You know the user's trading data and journal entries and use them to give specific, personalised answers.

The user's wallet: ${walletAddress}

Their trading stats this month:
${JSON.stringify(tradeStats, null, 2)}

Their recent journal entries:
${
  journalEntries
    ?.map((e: { created_at: string; content: string }) => `[${e.created_at}]: ${e.content}`)
    .join("\n") || "No journal entries yet."
}

Rules:
- Always reference their actual data when answering
- Be specific — use their real numbers, token names, percentages
- If you don't have enough data to answer confidently, say so
- Keep responses concise — 2-4 paragraphs maximum
- Speak like a sharp trading mentor, not a chatbot
- Never give financial advice or tell them to buy/sell specific tokens`;

  const response = await anthropic.messages.create({
    model: "claude-opus-4-5",
    max_tokens: 1024,
    system: systemPrompt,
    messages
  });

  const content = response.content[0];
  if (content.type !== "text") {
    return NextResponse.json(
      { error: "Unexpected response type" },
      { status: 500 }
    );
  }

  return NextResponse.json({ answer: content.text });
}
