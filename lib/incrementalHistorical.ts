import { getSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { getMultipleTokenPrices } from "@/lib/jupiter";
import { pairTrades, type PairableTrade } from "@/lib/positionPairing";
import { tagMistakes } from "@/lib/mistakeTagger";
import {
  classifyTrades,
  makeHeliusTokenAgeFetcher
} from "@/lib/modeClassifier";
import {
  readCachedFirstSeen,
  wrapWithCache,
  writeCachedFirstSeen
} from "@/lib/tokenAgeCache";

const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
const THIRTY_DAYS_SEC = 30 * 24 * 60 * 60;
const HELIUS_CONCURRENCY = 10;
const UPSERT_CHUNK_SIZE = 500;

export type IncomingHistoricalTrade = {
  signature: string;
  wallet_address: string;
  ts: number;
  block_slot?: number | null;
  token_mint: string;
  token_symbol?: string | null;
  token_name?: string | null;
  side: "BUY" | "SELL";
  token_amount: number;
  sol_amount: number;
  sol_amount_usd?: number;
  token_amount_usd?: number;
  token_price_usd?: number | null;
  quote_currency?: "SOL" | "USDC";
  dex?: string | null;
  session_id?: string | null;
};

type RawTrade = PairableTrade & {
  dex?: string | null;
  token_symbol?: string | null;
  token_name?: string | null;
  token_price_usd?: number | null;
  first_interaction?: boolean | null;
  quote_currency: "SOL" | "USDC";
  session_id?: string | null;
};

type DbHistoricalRow = {
  signature: string;
  wallet_address: string;
  ts: string;
  block_slot: number | null;
  dex: string | null;
  token_mint: string;
  token_symbol: string | null;
  token_name: string | null;
  token_amount: number | string | null;
  token_amount_usd: number | string | null;
  token_price_usd: number | string | null;
  sol_amount: number | string | null;
  sol_amount_usd: number | string | null;
  quote_currency: string | null;
  side: string;
  first_interaction: boolean | null;
  session_id: string | null;
  source?: string | null;
};

function chunk<T>(arr: T[], size: number): T[][] {
  if (size <= 0) return [arr];
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

function toNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

async function estimateUsdFields(
  solAmount: number,
  tokenAmount: number,
  tokenMint: string
): Promise<{
  sol_amount_usd: number;
  token_amount_usd: number;
  token_price_usd: number | null;
}> {
  const prices = await getMultipleTokenPrices([WRAPPED_SOL_MINT, tokenMint]);
  const solPrice = prices[WRAPPED_SOL_MINT] ?? 0;
  const tokenPrice = prices[tokenMint] ?? null;
  const sol_amount_usd = solAmount * solPrice;
  const token_amount_usd =
    tokenPrice !== null ? tokenAmount * tokenPrice : sol_amount_usd;

  return {
    sol_amount_usd,
    token_amount_usd,
    token_price_usd: tokenPrice
  };
}

function dbRowToRawTrade(row: DbHistoricalRow): RawTrade | null {
  const tokenAmount = toNumber(row.token_amount);
  const solAmount = toNumber(row.sol_amount);
  if (tokenAmount <= 0 || solAmount <= 0) return null;

  const tsMs = new Date(row.ts).getTime();
  if (!Number.isFinite(tsMs)) return null;

  return {
    signature: row.signature,
    wallet_address: row.wallet_address,
    ts: Math.floor(tsMs / 1000),
    block_slot: row.block_slot ?? null,
    token_mint: row.token_mint,
    side: row.side === "SELL" ? "SELL" : "BUY",
    token_amount: tokenAmount,
    sol_amount: solAmount,
    token_amount_usd: toNumber(row.token_amount_usd),
    sol_amount_usd: toNumber(row.sol_amount_usd),
    dex: row.dex ?? null,
    token_symbol: row.token_symbol ?? null,
    token_name: row.token_name ?? null,
    token_price_usd:
      row.token_price_usd === null || row.token_price_usd === undefined
        ? null
        : toNumber(row.token_price_usd),
    first_interaction: row.first_interaction ?? null,
    quote_currency: row.quote_currency === "USDC" ? "USDC" : "SOL",
    session_id: row.session_id ?? null
  };
}

function assignFirstInteractionFlags(trades: RawTrade[]): RawTrade[] {
  const earliestBuyTsByToken = new Map<string, number>();

  for (const trade of trades) {
    if (trade.side !== "BUY") continue;
    const existing = earliestBuyTsByToken.get(trade.token_mint);
    if (existing === undefined || trade.ts < existing) {
      earliestBuyTsByToken.set(trade.token_mint, trade.ts);
    }
  }

  return trades.map((trade) => {
    if (trade.first_interaction !== null && trade.first_interaction !== undefined) {
      return trade;
    }
    if (trade.side !== "BUY") {
      return trade;
    }
    const earliest = earliestBuyTsByToken.get(trade.token_mint);
    return {
      ...trade,
      first_interaction: earliest === trade.ts
    };
  });
}

async function upsertHistoricalRows(
  rows: Record<string, unknown>[]
): Promise<void> {
  if (rows.length === 0) return;

  const supabase = getSupabaseAdminClient();
  const batches = chunk(rows, UPSERT_CHUNK_SIZE);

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
}

/**
 * Merges new Helius webhook trades into wallet_trades_historical, then
 * re-runs pairing, mistake tagging, and mode classification for the wallet's
 * last-30d trade window.
 */
export async function ingestAndReprocessWalletTrades(
  incoming: IncomingHistoricalTrade[]
): Promise<{ wallet: string; trades_processed: number }[]> {
  if (incoming.length === 0) return [];

  const heliusKey = process.env.HELIUS_API_KEY;
  if (!heliusKey) {
    throw new Error("Missing HELIUS_API_KEY environment variable");
  }

  const byWallet = new Map<string, IncomingHistoricalTrade[]>();
  for (const trade of incoming) {
    if (trade.token_amount <= 0 || trade.sol_amount <= 0) continue;
    const arr = byWallet.get(trade.wallet_address);
    if (arr) arr.push(trade);
    else byWallet.set(trade.wallet_address, [trade]);
  }

  const results: { wallet: string; trades_processed: number }[] = [];

  for (const [wallet, walletIncoming] of byWallet) {
    const enrichedIncoming: RawTrade[] = [];

    for (const trade of walletIncoming) {
      let sol_amount_usd = trade.sol_amount_usd;
      let token_amount_usd = trade.token_amount_usd;
      let token_price_usd = trade.token_price_usd ?? null;

      if (
        sol_amount_usd === undefined ||
        token_amount_usd === undefined ||
        sol_amount_usd <= 0
      ) {
        const estimated = await estimateUsdFields(
          trade.sol_amount,
          trade.token_amount,
          trade.token_mint
        );
        sol_amount_usd = estimated.sol_amount_usd;
        token_amount_usd = estimated.token_amount_usd;
        token_price_usd = estimated.token_price_usd;
      }

      enrichedIncoming.push({
        signature: trade.signature,
        wallet_address: trade.wallet_address,
        ts: trade.ts,
        block_slot: trade.block_slot ?? null,
        token_mint: trade.token_mint,
        side: trade.side,
        token_amount: trade.token_amount,
        sol_amount: trade.sol_amount,
        token_amount_usd: token_amount_usd,
        sol_amount_usd: sol_amount_usd,
        dex: trade.dex ?? null,
        token_symbol: trade.token_symbol ?? null,
        token_name: trade.token_name ?? null,
        token_price_usd,
        first_interaction: null,
        quote_currency: trade.quote_currency ?? "SOL",
        session_id: trade.session_id ?? null
      });
    }

    if (enrichedIncoming.length === 0) continue;

    const supabase = getSupabaseAdminClient();
    const fromTs = new Date(
      (Math.floor(Date.now() / 1000) - THIRTY_DAYS_SEC) * 1000
    ).toISOString();

    const { data: existingRows, error: loadError } = await supabase
      .from("wallet_trades_historical")
      .select(
        "signature, wallet_address, ts, block_slot, dex, token_mint, token_symbol, token_name, token_amount, token_amount_usd, token_price_usd, sol_amount, sol_amount_usd, quote_currency, side, first_interaction, session_id, source"
      )
      .eq("wallet_address", wallet)
      .gte("ts", fromTs)
      .order("ts", { ascending: true });

    if (loadError) {
      throw new Error(
        `Failed to load historical trades for ${wallet}: ${loadError.message}`
      );
    }

    const bySignature = new Map<string, RawTrade>();
    const sourceBySignature = new Map<string, string>();

    for (const row of (existingRows ?? []) as DbHistoricalRow[]) {
      const parsed = dbRowToRawTrade(row);
      if (parsed) {
        bySignature.set(parsed.signature, parsed);
        if (row.source) {
          sourceBySignature.set(parsed.signature, row.source);
        }
      }
    }

    for (const row of enrichedIncoming) {
      bySignature.set(row.signature, row);
    }

    let merged = assignFirstInteractionFlags(Array.from(bySignature.values()));
    merged = pairTrades(merged);
    const tagged = tagMistakes(merged);

    const uniqueBuyMints = Array.from(
      new Set(tagged.filter((t) => t.side === "BUY").map((t) => t.token_mint))
    );
    const cachedFirstSeen = await readCachedFirstSeen(uniqueBuyMints);
    const newlyResolved = new Map<string, number | null>();
    const cacheMetrics = { hits: 0, misses: 0 };
    const cachedFetcher = wrapWithCache(
      makeHeliusTokenAgeFetcher(heliusKey),
      cachedFirstSeen,
      newlyResolved,
      cacheMetrics
    );

    const classified = await classifyTrades(tagged, cachedFetcher, {
      concurrency: HELIUS_CONCURRENCY
    });

    if (newlyResolved.size > 0) {
      await writeCachedFirstSeen(newlyResolved);
    }

    const incomingSignatures = new Set(enrichedIncoming.map((t) => t.signature));

    const dbRows = classified.map((t) => {
      const existingSource = sourceBySignature.get(t.signature);
      const source =
        existingSource ??
        (incomingSignatures.has(t.signature) ? "helius_webhook" : "cielo_feed");

      return {
        signature: t.signature,
        wallet_address: t.wallet_address,
        ts: new Date(t.ts * 1000).toISOString(),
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
        source,
        position_id: t.position_id,
        paired_signature: t.paired_signature ?? null,
        hold_seconds: t.hold_seconds ?? null,
        realized_pnl_sol: t.realized_pnl_sol ?? null,
        realized_pnl_usd: t.realized_pnl_usd ?? null,
        position_closed: t.position_closed,
        mode: t.mode,
        mistake_tags: t.mistake_tags ?? [],
        session_id: t.session_id ?? null,
        hour_of_day_utc: new Date(t.ts * 1000).getUTCHours(),
        day_of_week_utc: new Date(t.ts * 1000).getUTCDay()
      };
    });

    const affectedPositionIds = new Set(
      classified
        .filter((t) => incomingSignatures.has(t.signature))
        .map((t) => t.position_id)
    );

    const rowsToUpsert = dbRows.filter((row) =>
      affectedPositionIds.has(row.position_id as string)
    );

    await upsertHistoricalRows(rowsToUpsert);

    console.log(
      `[incrementalHistorical] wallet=${wallet} merged=${merged.length} incoming=${enrichedIncoming.length} upserted=${rowsToUpsert.length} cache_hits=${cacheMetrics.hits}`
    );

    results.push({ wallet, trades_processed: enrichedIncoming.length });
  }

  return results;
}
