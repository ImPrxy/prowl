import { NextResponse } from "next/server";
import { createSupabaseClient } from "../../../supabase-client";

export async function POST(request: Request) {
  const { sessionId } = await request.json();

  if (!sessionId) {
    return NextResponse.json({ error: "sessionId is required" }, { status: 400 });
  }

  const supabase = createSupabaseClient();

  await supabase
    .from("sessions")
    .update({ last_activity_at: new Date().toISOString() })
    .eq("id", sessionId)
    .eq("status", "active");

  return NextResponse.json({ ok: true });
}
