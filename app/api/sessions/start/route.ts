import { NextResponse } from "next/server";
import { createSupabaseClient } from "../../../supabase-client";

export async function POST(request: Request) {
  const { walletAddress } = await request.json();

  if (!walletAddress) {
    return NextResponse.json(
      { error: "walletAddress is required" },
      { status: 400 }
    );
  }

  const supabase = createSupabaseClient();

  await supabase
    .from("sessions")
    .update({
      status: "ended",
      ended_at: new Date().toISOString()
    })
    .eq("wallet_address", walletAddress)
    .eq("status", "active");

  const { data, error } = await supabase
    .from("sessions")
    .insert({
      wallet_address: walletAddress,
      status: "active",
      started_at: new Date().toISOString(),
      last_activity_at: new Date().toISOString()
    })
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error }, { status: 500 });
  }

  return NextResponse.json({ session: data });
}
