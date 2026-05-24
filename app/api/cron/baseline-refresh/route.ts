import { NextResponse } from "next/server";
import { runBaselineRefresh } from "@/lib/baselineRefresh";
import { getSupabaseAdminClient } from "@/lib/supabaseAdmin";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const CRON_TIME_BUDGET_MS = 50_000;

function verifyCronAuth(request: Request): boolean {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    console.error("[cron/baseline-refresh] CRON_SECRET is not configured");
    return false;
  }

  const authHeader = request.headers.get("authorization");
  return authHeader === `Bearer ${cronSecret}`;
}

async function getOnboardedWalletsStalestFirst(): Promise<string[]> {
  const supabase = getSupabaseAdminClient();

  const { data: users, error: usersError } = await supabase
    .from("users")
    .select("wallet_address")
    .eq("has_completed_onboarding", true);

  if (usersError) {
    throw new Error(`Failed to load onboarded users: ${usersError.message}`);
  }

  const wallets = (users ?? [])
    .map((row) => row.wallet_address)
    .filter((wallet): wallet is string => typeof wallet === "string");

  if (wallets.length === 0) {
    return [];
  }

  const { data: baselines, error: baselinesError } = await supabase
    .from("wallet_baselines")
    .select("wallet_address, computed_at")
    .eq("timeframe", "30d")
    .in("wallet_address", wallets);

  if (baselinesError) {
    throw new Error(`Failed to load baseline timestamps: ${baselinesError.message}`);
  }

  const computedAtByWallet = new Map<string, string>();
  for (const row of baselines ?? []) {
    if (typeof row.wallet_address === "string" && typeof row.computed_at === "string") {
      computedAtByWallet.set(row.wallet_address, row.computed_at);
    }
  }

  return wallets.sort((a, b) => {
    const aTime = computedAtByWallet.has(a)
      ? new Date(computedAtByWallet.get(a)!).getTime()
      : 0;
    const bTime = computedAtByWallet.has(b)
      ? new Date(computedAtByWallet.get(b)!).getTime()
      : 0;
    return aTime - bTime;
  });
}

export async function GET(request: Request) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const startedAt = Date.now();
  const succeeded: string[] = [];
  const failed: Array<{ wallet: string; error: string }> = [];
  const deferred: string[] = [];

  try {
    const wallets = await getOnboardedWalletsStalestFirst();
    console.log(
      `[cron/baseline-refresh] start wallets=${wallets.length} budget_ms=${CRON_TIME_BUDGET_MS}`
    );

    for (let i = 0; i < wallets.length; i += 1) {
      const wallet = wallets[i];
      const elapsed = Date.now() - startedAt;
      if (elapsed >= CRON_TIME_BUDGET_MS) {
        deferred.push(...wallets.slice(i));
        break;
      }

      try {
        await runBaselineRefresh(wallet);
        succeeded.push(wallet);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown error";
        console.error(`[cron/baseline-refresh] failed wallet=${wallet}:`, err);
        failed.push({ wallet, error: message });
      }
    }

    const elapsedMs = Date.now() - startedAt;
    console.log(
      `[cron/baseline-refresh] complete elapsed_ms=${elapsedMs} succeeded=${succeeded.length} failed=${failed.length} deferred=${deferred.length}`
    );

    return NextResponse.json({
      ok: true,
      elapsed_ms: elapsedMs,
      wallets_total: wallets.length,
      succeeded,
      failed,
      deferred
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[cron/baseline-refresh] error:", err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
