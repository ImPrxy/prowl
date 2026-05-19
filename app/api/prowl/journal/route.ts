import { NextResponse } from "next/server";
import { createSupabaseClient } from "../../../supabase-client";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const wallet = searchParams.get("wallet");
  const limit = parseInt(searchParams.get("limit") || "50", 10);

  if (!wallet) {
    return NextResponse.json(
      { error: "Missing required query parameter: wallet" },
      { status: 400 }
    );
  }

  const supabase = createSupabaseClient();

  const { data, error } = await supabase
    .from("journal_entries")
    .select("*")
    .eq("wallet_address", wallet)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    return NextResponse.json({ error }, { status: 500 });
  }

  return NextResponse.json({ entries: data });
}

export async function POST(request: Request) {
  const { walletAddress, content } = await request.json();

  if (!walletAddress || !content?.trim()) {
    return NextResponse.json(
      { error: "walletAddress and content are required" },
      { status: 400 }
    );
  }

  const supabase = createSupabaseClient();

  const { data, error } = await supabase
    .from("journal_entries")
    .insert({ wallet_address: walletAddress, content: content.trim() })
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error }, { status: 500 });
  }

  return NextResponse.json({ entry: data });
}
