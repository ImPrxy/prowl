import { NextResponse } from "next/server";
import { getSupabaseAdminClient } from "@/lib/supabaseAdmin";
import {
  CieloApiError,
  getFeed,
  getTotalStats,
  getTradingStats,
  type CieloFeedItem
} from "@/lib/cielo";
import { pairTrades, type PairableTrade } from "@/lib/positionPairing";
import { tagMistakes } from "@/lib/mistakeTagger";
import {
  classifyTrades,
  makeHeliusTokenAgeFetcher
} from "@/lib/modeClassifier";
import { buildBaselineRow } from "@/lib/baselineAggregator";
import {
  readCachedFirstSeen,
  wrapWithCache,
  writeCachedFirstSeen
} from "@/lib/tokenAgeCache";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NATIVE_PLACEHOLDER = "native";
const THIRTY_DAYS_SEC = 30 * 24 * 60 * 60;
const FEED_PAGE_LIMIT = 100;
const FEED_MAX_PAGES = 10;
const HISTORICAL_UPSERT_CHUNK_SIZE = 500;
const SKIP_SAMPLE_LIMIT = 3;
const HELIUS_CONCURRENCY = 25;

type QuoteCurrency = "SOL" | "USDC";

type RawTrade = PairableTrade & {
  dex?: string | null;
  token_symbol?: string | null;
  token_name?: string | null;
  token_price_usd?: number | null;
  first_interaction?: boolean | null;
  quote_currency: QuoteCurrency;
};

type SkipReason =
  | "both_sides_quote"
  | "neither_side_quote"
  | "missing_fields"
  | "zero_amounts";

type SkipSample = {
  tx_hash: string;
  token0_symbol?: string;
  token1_symbol?: string;
  token0_address?: string;
  token1_address?: string;
};

type NormalizeResult =
  | { ok: true; trade: RawTrade }
  | { ok: false; reason: SkipReason; sample: SkipSample };

function detectQuoteCurrency(
  addr: string | undefined | null
): QuoteCurrency | null {
  if (!addr) return null;
  if (addr === NATIVE_PLACEHOLDER || addr === WRAPPED_SOL_MINT) return "SOL";
  if (addr === USDC_MINT) return "USDC";
  return null;
}

function toFiniteNumber(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

function sampleFromItem(item: CieloFeedItem): SkipSample {
  return {
    tx_hash: item.tx_hash,
    token0_symbol: item.token0_symbol,
    token1_symbol: item.token1_symbol,
    token0_address: item.token0_address,
    token1_address: item.token1_address
  };
}

function normalizeCieloFeedItem(
  item: CieloFeedItem,
  wallet: string
): NormalizeResult {
  const q0 = detectQuoteCurrency(item.token0_address);
  const q1 = detectQuoteCurrency(item.token1_address);

  // Both sides quote (SOL<>USDC, etc.) — stablecoin/cash conversion, not a memecoin trade.
  if (q0 && q1) {
    return { ok: false, reason: "both_sides_quote", sample: sampleFromItem(item) };
  }
  // Neither side quote — token<>token swap, out of scope.
  if (!q0 && !q1) {
    return { ok: false, reason: "neither_side_quote", sample: sampleFromItem(item) };
  }

  const quoteIsSide0 = q0 !== null;
  const quoteCurrency = (q0 ?? q1) as QuoteCurrency;

  const tokenMint = quoteIsSide0 ? item.token1_address : item.token0_address;
  const tokenSymbol = quoteIsSide0 ? item.token1_symbol : item.token0_symbol;
  const tokenName = quoteIsSide0 ? item.token1_name : item.token0_name;
  const tokenAmount = toFiniteNumber(
    quoteIsSide0 ? item.token1_amount : item.token0_amount
  );
  const tokenAmountUsd = toFiniteNumber(
    quoteIsSide0 ? item.token1_amount_usd : item.token0_amount_usd
  );
  const tokenPriceUsd = toFiniteNumber(
    quoteIsSide0 ? item.token1_price_usd : item.token0_price_usd
  );
  const quoteAmount = toFiniteNumber(
    quoteIsSide0 ? item.token0_amount : item.token1_amount
  );
  const quoteAmountUsd = toFiniteNumber(
    quoteIsSide0 ? item.token0_amount_usd : item.token1_amount_usd
  );

  if (!tokenMint || !item.tx_hash || !item.timestamp) {
    return { ok: false, reason: "missing_fields", sample: sampleFromItem(item) };
  }
  if (tokenAmount <= 0 || quoteAmount <= 0) {
    return { ok: false, reason: "zero_amounts", sample: sampleFromItem(item) };
  }

  return {
    ok: true,
    trade: {
      signature: item.tx_hash,
      wallet_address: wallet,
      ts: item.timestamp,
      block_slot: item.block ?? null,
      token_mint: tokenMint,
      side: item.is_sell ? "SELL" : "BUY",
      token_amount: tokenAmount,
      // sol_amount/sol_amount_usd carry the quote-side amount regardless of currency.
      // quote_currency tells you whether it's SOL or USDC.
      sol_amount: quoteAmount,
      sol_amount_usd: quoteAmountUsd,
      token_amount_usd: tokenAmountUsd,
      quote_currency: quoteCurrency,
      dex: item.dex ?? null,
      token_symbol: tokenSymbol ?? null,
      token_name: tokenName ?? null,
      token_price_usd: tokenPriceUsd,
      first_interaction: item.first_interaction ?? null
    }
  };
}

function chunk<T>(arr: T[], size: number): T[][] {
  if (size <= 0) return [arr];
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

async function softCieloCall<T>(
  fn: () => Promise<T>,
  label: string
): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    if (
      err instanceof CieloApiError &&
      err.cieloMessage.toLowerCase().startsWith("empty response")
    ) {
      console.warn(`[baseline/refresh] ${label} returned empty body — treating as null`);
      return null;
    }
    throw err;
  }
}

async function runBaselineRefresh(wallet: string) {
  const heliusKey = process.env.HELIUS_API_KEY;
  if (!process.env.CIELO_API_KEY) {
    throw new Error("Missing CIELO_API_KEY environment variable");
  }
  if (!heliusKey) {
    throw new Error("Missing HELIUS_API_KEY environment variable");
  }

  const supabase = getSupabaseAdminClient();

  const nowSec = Math.floor(Date.now() / 1000);
  const fromTs = nowSec - THIRTY_DAYS_SEC;
  const startedAt = Date.now();

  console.log(`[baseline/refresh] start wallet=${wallet}`);

  const [totalStats, tradingStats, feedItems] = await Promise.all([
    softCieloCall(() => getTotalStats(wallet, "30d"), "getTotalStats"),
    softCieloCall(() => getTradingStats(wallet, "30d"), "getTradingStats"),
    getFeed(wallet, {
      chains: "solana",
      txTypes: "swap",
      fromTimestamp: fromTs,
      toTimestamp: nowSec,
      limit: FEED_PAGE_LIMIT,
      maxPages: FEED_MAX_PAGES
    })
  ]);

  console.log(
    `[baseline/refresh] cielo done feedItems=${feedItems.length} totalStats=${
      totalStats ? "ok" : "null"
    } tradingStats=${tradingStats ? "ok" : "null"}`
  );

  const normalized: RawTrade[] = [];
  const skipCounts: Record<SkipReason, number> = {
    both_sides_quote: 0,
    neither_side_quote: 0,
    missing_fields: 0,
    zero_amounts: 0
  };
  const skipSamples: Record<SkipReason, SkipSample[]> = {
    both_sides_quote: [],
    neither_side_quote: [],
    missing_fields: [],
    zero_amounts: []
  };
  const quoteCurrencyCounts: Record<QuoteCurrency, number> = { SOL: 0, USDC: 0 };

  for (const item of feedItems) {
    const result = normalizeCieloFeedItem(item, wallet);
    if (result.ok) {
      normalized.push(result.trade);
      quoteCurrencyCounts[result.trade.quote_currency] += 1;
    } else {
      skipCounts[result.reason] += 1;
      if (skipSamples[result.reason].length < SKIP_SAMPLE_LIMIT) {
        skipSamples[result.reason].push(result.sample);
      }
    }
  }

  const skippedTotal = Object.values(skipCounts).reduce((a, b) => a + b, 0);
  console.log(
    `[baseline/refresh] normalized=${normalized.length} skipped=${skippedTotal} quote=${JSON.stringify(quoteCurrencyCounts)} skip_breakdown=${JSON.stringify(skipCounts)}`
  );
  for (const reason of Object.keys(skipSamples) as SkipReason[]) {
    const samples = skipSamples[reason];
    if (samples.length === 0) continue;
    console.log(
      `[baseline/refresh] sample ${reason} (${skipCounts[reason]} total): ${JSON.stringify(samples)}`
    );
  }

  const paired = pairTrades(normalized);
  const tagged = tagMistakes(paired);

  const uniqueBuyMints = Array.from(
    new Set(tagged.filter((t) => t.side === "BUY").map((t) => t.token_mint))
  );
  const cacheReadStart = Date.now();
  const cachedFirstSeen = await readCachedFirstSeen(uniqueBuyMints);
  const cacheReadMs = Date.now() - cacheReadStart;
  console.log(
    `[baseline/refresh] token-age cache: ${cachedFirstSeen.size}/${uniqueBuyMints.length} hits (read ${cacheReadMs}ms)`
  );

  const newlyResolved = new Map<string, number | null>();
  const cacheMetrics = { hits: 0, misses: 0 };
  const heliusFetcher = makeHeliusTokenAgeFetcher(heliusKey);
  const cachedFetcher = wrapWithCache(
    heliusFetcher,
    cachedFirstSeen,
    newlyResolved,
    cacheMetrics
  );

  const classifyStart = Date.now();
  const classified = await classifyTrades(tagged, cachedFetcher, {
    concurrency: HELIUS_CONCURRENCY
  });
  const classifyMs = Date.now() - classifyStart;
  console.log(
    `[baseline/refresh] classifyTrades done in ${classifyMs}ms (hits=${cacheMetrics.hits} misses=${cacheMetrics.misses})`
  );

  if (newlyResolved.size > 0) {
    const cacheWriteStart = Date.now();
    await writeCachedFirstSeen(newlyResolved);
    console.log(
      `[baseline/refresh] persisted ${newlyResolved.size} new token-age entries in ${Date.now() - cacheWriteStart}ms`
    );
  }

  const baseline = buildBaselineRow({
    walletAddress: wallet,
    timeframe: "30d",
    totalStats,
    tradingStats,
    trades: classified
  });

  const historicalRows = classified.map((t) => {
    const date = new Date(t.ts * 1000);
    return {
      signature: t.signature,
      wallet_address: t.wallet_address,
      ts: date.toISOString(),
      block_slot: t.block_slot ?? null,
      dex: t.dex ?? null,
      token_mint: t.token_mint,
      token_symbol: t.token_symbol ?? null,
      token_name: t.token_name ?? null,
      token_amount: t.token_amount,
      token_amount_usd: t.token_amount_usd,
      token_price_usd: t.token_price_usd ?? null,
      sol_amount: t.sol_amount,
      sol_amount_usd: t.sol_amount_usd,
      quote_currency: t.quote_currency,
      side: t.side,
      first_interaction: t.first_interaction ?? null,
      source: "cielo_feed",
      position_id: t.position_id,
      paired_signature: t.paired_signature ?? null,
      hold_seconds: t.hold_seconds ?? null,
      realized_pnl_sol: t.realized_pnl_sol ?? null,
      realized_pnl_usd: t.realized_pnl_usd ?? null,
      position_closed: t.position_closed,
      mode: t.mode,
      mistake_tags: t.mistake_tags ?? [],
      hour_of_day_utc: date.getUTCHours(),
      day_of_week_utc: date.getUTCDay()
    };
  });

  if (historicalRows.length > 0) {
    const batches = chunk(historicalRows, HISTORICAL_UPSERT_CHUNK_SIZE);
    for (let i = 0; i < batches.length; i += 1) {
      const { error } = await supabase
        .from("wallet_trades_historical")
        .upsert(batches[i], { onConflict: "signature" });
      if (error) {
        throw new Error(
          `wallet_trades_historical upsert failed (batch ${i + 1}/${batches.length}): ${error.message}`
        );
      }
    }
    console.log(
      `[baseline/refresh] upserted historical rows=${historicalRows.length} in ${batches.length} batch(es)`
    );
  } else {
    console.log("[baseline/refresh] no historical rows to upsert");
  }

  const { error: baselineError } = await supabase
    .from("wallet_baselines")
    .upsert(baseline, { onConflict: "wallet_address,timeframe" });

  if (baselineError) {
    throw new Error(
      `wallet_baselines upsert failed: ${baselineError.message}`
    );
  }

  const elapsedMs = Date.now() - startedAt;
  console.log(
    `[baseline/refresh] complete wallet=${wallet} elapsed_ms=${elapsedMs}`
  );

  return {
    ok: true as const,
    wallet,
    timeframe: "30d" as const,
    computed_at: baseline.computed_at,
    elapsed_ms: elapsedMs,
    trades_ingested: historicalRows.length,
    feed_items_received: feedItems.length,
    feed_items_skipped: skippedTotal,
    skip_breakdown: skipCounts,
    quote_currency_counts: quoteCurrencyCounts,
    token_age_cache: {
      unique_mints: uniqueBuyMints.length,
      hits: cacheMetrics.hits,
      misses: cacheMetrics.misses,
      newly_persisted: newlyResolved.size
    },
    summary: {
      trades_count: baseline.trades_count,
      buy_count: baseline.buy_count,
      sell_count: baseline.sell_count,
      winrate_pct: baseline.winrate_pct,
      realized_pnl_usd: baseline.realized_pnl_usd,
      combined_pnl_usd: baseline.combined_pnl_usd,
      r_multiple: baseline.r_multiple,
      inferred_archetype: baseline.inferred_archetype,
      inferred_archetype_confidence: baseline.inferred_archetype_confidence,
      mistake_counts: {
        panic_sell: baseline.panic_sell_count,
        bagheld: baseline.bagheld_count,
        revenge: baseline.revenge_count,
        oversized: baseline.oversized_count,
        oversized_loss: baseline.oversized_loss_count,
        reentry_fast: baseline.reentry_fast_count,
        reentry_slow: baseline.reentry_slow_count
      }
    }
  };
}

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

// GET mirrors POST for convenience (manual testing / cron pings).
export async function GET(request: Request) {
  return POST(request);
}
