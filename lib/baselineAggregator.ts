import type {
  CieloHoldingDistribution,
  CieloRoiDistribution,
  CieloTotalStats,
  CieloTradingStats
} from "./cielo";
import {
  ARCHETYPE_DEGEN,
  ARCHETYPE_CONVICTION,
  ARCHETYPE_HYBRID,
  AMBIGUOUS_MODE,
  CONVICTION_MODE,
  DEGEN_MODE,
  inferArchetype,
  type ArchetypeLabel,
  type ClassifiableTrade,
  type ClassifiedTrade,
  type TradeMode
} from "./modeClassifier";
import {
  BAGHELD_TAG,
  OVERSIZED_LOSS_TAG,
  OVERSIZED_TAG,
  PANIC_SELL_TAG,
  REENTRY_FAST_TAG,
  REENTRY_SLOW_TAG,
  REVENGE_TAG
} from "./mistakeTagger";

export type AggregatorTrade = ClassifiedTrade<ClassifiableTrade> & {
  mistake_tags?: string[];
  first_interaction?: boolean | null;
  dex?: string | null;
};

export type BaselineBucket = {
  trades: number;
  wins: number;
  losses: number;
  win_rate_pct: number;
  total_pnl_usd: number;
  avg_pnl_usd: number;
  avg_buy_size_usd: number;
};

export type BaselineRow = {
  wallet_address: string;
  timeframe: string;
  computed_at: string;

  trades_count: number;
  swaps_count: number;
  buy_count: number;
  sell_count: number;

  realized_pnl_usd: number;
  unrealized_pnl_usd: number;
  combined_pnl_usd: number;
  realized_roi_pct: number;
  combined_roi_pct: number;

  total_buy_usd: number;
  total_sell_usd: number;

  winrate_pct: number;
  win_count: number;
  loss_count: number;

  avg_holding_time_sec: number;
  median_holding_time_sec: number;
  consecutive_trading_days: number;

  avg_buy_amount_usd: number;
  avg_sell_amount_usd: number;

  roi_distribution: CieloRoiDistribution | null;
  holding_distribution: CieloHoldingDistribution | null;

  by_hour_utc: Record<string, BaselineBucket>;
  by_day_of_week: Record<string, BaselineBucket>;
  by_venue: Record<string, BaselineBucket>;
  by_size_band: Record<string, BaselineBucket>;

  r_multiple: number | null;

  panic_sell_count: number;
  panic_sell_rate_pct: number;
  paper_handed_count: number;
  paper_handed_rate_pct: number;
  bagheld_count: number;
  bagheld_rate_pct: number;
  revenge_count: number;
  revenge_rate_pct: number;
  oversized_count: number;
  oversized_loss_count: number;
  oversized_loss_rate_pct: number;
  reentry_fast_count: number;
  reentry_fast_rate_pct: number;
  reentry_slow_count: number;
  reentry_slow_rate_pct: number;

  pct_degen_mode_trades: number;
  pct_conviction_mode_trades: number;
  inferred_archetype: ArchetypeLabel | null;
  inferred_archetype_confidence: number;
};

const SIZE_BANDS: Array<{ label: string; min: number; max: number }> = [
  { label: "micro_lt_25", min: 0, max: 25 },
  { label: "small_25_to_100", min: 25, max: 100 },
  { label: "medium_100_to_500", min: 100, max: 500 },
  { label: "large_gt_500", min: 500, max: Infinity }
];

function emptyBucket(): BaselineBucket {
  return {
    trades: 0,
    wins: 0,
    losses: 0,
    win_rate_pct: 0,
    total_pnl_usd: 0,
    avg_pnl_usd: 0,
    avg_buy_size_usd: 0
  };
}

function finalizeBucket(bucket: BaselineBucket): BaselineBucket {
  if (bucket.trades > 0) {
    bucket.win_rate_pct = (bucket.wins / bucket.trades) * 100;
    bucket.avg_pnl_usd = bucket.total_pnl_usd / bucket.trades;
    bucket.avg_buy_size_usd =
      bucket.avg_buy_size_usd > 0
        ? bucket.avg_buy_size_usd / bucket.trades
        : 0;
  }
  return bucket;
}

function sizeBandFor(usd: number): string {
  for (const band of SIZE_BANDS) {
    if (usd >= band.min && usd < band.max) return band.label;
  }
  return SIZE_BANDS[SIZE_BANDS.length - 1].label;
}

function safeNum(v: number | null | undefined): number {
  if (v === null || v === undefined || Number.isNaN(v)) return 0;
  return v;
}

function safePct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return (numerator / denominator) * 100;
}

function pickFirstBuy(rows: AggregatorTrade[]): AggregatorTrade | null {
  let earliest: AggregatorTrade | null = null;
  for (const row of rows) {
    if (row.side !== "BUY") continue;
    if (!earliest || row.ts < earliest.ts) earliest = row;
  }
  return earliest;
}

function uniqueClosedPositions(
  trades: AggregatorTrade[]
): { position_id: string; rows: AggregatorTrade[]; firstBuy: AggregatorTrade | null }[] {
  const byPosition = new Map<string, AggregatorTrade[]>();
  for (const t of trades) {
    const arr = byPosition.get(t.position_id);
    if (arr) arr.push(t);
    else byPosition.set(t.position_id, [t]);
  }
  const out: { position_id: string; rows: AggregatorTrade[]; firstBuy: AggregatorTrade | null }[] = [];
  for (const [position_id, rows] of byPosition) {
    if (!rows.some((r) => r.position_closed)) continue;
    out.push({ position_id, rows, firstBuy: pickFirstBuy(rows) });
  }
  return out;
}

function recordBucket(
  buckets: Record<string, BaselineBucket>,
  key: string,
  isWin: boolean,
  pnlUsd: number,
  buyUsd: number | null
) {
  if (!buckets[key]) buckets[key] = emptyBucket();
  const b = buckets[key];
  b.trades += 1;
  if (isWin) b.wins += 1;
  else b.losses += 1;
  b.total_pnl_usd += pnlUsd;
  if (buyUsd !== null && buyUsd >= 0) {
    b.avg_buy_size_usd += buyUsd;
  }
}

function finalizeBuckets(
  buckets: Record<string, BaselineBucket>
): Record<string, BaselineBucket> {
  for (const key of Object.keys(buckets)) {
    finalizeBucket(buckets[key]);
  }
  return buckets;
}

function computeRMultiple(
  trades: AggregatorTrade[]
): number | null {
  const seen = new Set<string>();
  const winnerPnls: number[] = [];
  const loserPnls: number[] = [];
  for (const t of trades) {
    if (!t.position_closed) continue;
    if (seen.has(t.position_id)) continue;
    seen.add(t.position_id);
    const pnl = t.realized_pnl_usd ?? 0;
    if (pnl > 0) winnerPnls.push(pnl);
    if (pnl < 0) loserPnls.push(Math.abs(pnl));
  }
  if (winnerPnls.length === 0 || loserPnls.length === 0) return null;
  const avgWinner = winnerPnls.reduce((a, b) => a + b, 0) / winnerPnls.length;
  const avgLoser = loserPnls.reduce((a, b) => a + b, 0) / loserPnls.length;
  if (avgLoser <= 0) return null;
  return avgWinner / avgLoser;
}

function countWinsLossesFromRoi(
  dist: CieloRoiDistribution | null | undefined
): { wins: number; losses: number } {
  if (!dist) return { wins: 0, losses: 0 };
  const wins =
    safeNum(dist.roi_above_500) +
    safeNum(dist.roi_200_to_500) +
    safeNum(dist.roi_50_to_200) +
    safeNum(dist.roi_0_to_50);
  const losses = safeNum(dist.roi_neg50_to_0) + safeNum(dist.roi_below_neg50);
  return { wins, losses };
}

function countModeDistribution(
  trades: AggregatorTrade[]
): { pct_degen: number; pct_conviction: number } {
  const seen = new Set<string>();
  let degen = 0;
  let conviction = 0;
  let total = 0;
  for (const t of trades) {
    if (!t.position_closed) continue;
    if (seen.has(t.position_id)) continue;
    seen.add(t.position_id);
    total += 1;
    if (t.mode === DEGEN_MODE) degen += 1;
    else if (t.mode === CONVICTION_MODE) conviction += 1;
  }
  if (total === 0) return { pct_degen: 0, pct_conviction: 0 };
  return {
    pct_degen: (degen / total) * 100,
    pct_conviction: (conviction / total) * 100
  };
}

export type BuildBaselineParams = {
  walletAddress: string;
  timeframe: string;
  totalStats: CieloTotalStats | null;
  tradingStats: CieloTradingStats | null;
  trades: AggregatorTrade[];
};

export function buildBaselineRow(params: BuildBaselineParams): BaselineRow {
  const { walletAddress, timeframe, totalStats, tradingStats, trades } = params;

  const positionEntries = uniqueClosedPositions(trades);
  const closedPositionsCount = positionEntries.length;
  const buyTrades = trades.filter((t) => t.side === "BUY");
  const buyCount = buyTrades.length;

  const byHour: Record<string, BaselineBucket> = {};
  const byDay: Record<string, BaselineBucket> = {};
  const byVenue: Record<string, BaselineBucket> = {};
  const bySize: Record<string, BaselineBucket> = {};

  for (const { rows, firstBuy } of positionEntries) {
    const closingRow = rows.find((r) => r.position_closed);
    if (!closingRow) continue;
    const pnl = closingRow.realized_pnl_usd ?? 0;
    const isWin = pnl > 0;

    const refTs = firstBuy?.ts ?? closingRow.ts;
    const refDate = new Date(refTs * 1000);
    const hour = String(refDate.getUTCHours());
    const day = String(refDate.getUTCDay());

    const venue = firstBuy?.dex || "unknown";

    const totalBuyUsd = rows
      .filter((r) => r.side === "BUY")
      .reduce((s, r) => s + safeNum(r.sol_amount_usd), 0);

    const sizeBandKey = sizeBandFor(totalBuyUsd);

    recordBucket(byHour, hour, isWin, pnl, totalBuyUsd);
    recordBucket(byDay, day, isWin, pnl, totalBuyUsd);
    recordBucket(byVenue, venue, isWin, pnl, totalBuyUsd);
    recordBucket(bySize, sizeBandKey, isWin, pnl, totalBuyUsd);
  }

  finalizeBuckets(byHour);
  finalizeBuckets(byDay);
  finalizeBuckets(byVenue);
  finalizeBuckets(bySize);

  let panicSells = 0;
  let bagholds = 0;
  let revenges = 0;
  let oversizedAll = 0;
  let oversizedLosses = 0;
  let reentryFast = 0;
  let reentrySlow = 0;
  for (const t of trades) {
    const tags = t.mistake_tags ?? [];
    if (tags.includes(PANIC_SELL_TAG)) panicSells += 1;
    if (tags.includes(BAGHELD_TAG)) bagholds += 1;
    if (tags.includes(REVENGE_TAG)) revenges += 1;
    if (tags.includes(OVERSIZED_TAG)) oversizedAll += 1;
    if (tags.includes(OVERSIZED_LOSS_TAG)) oversizedLosses += 1;
    if (tags.includes(REENTRY_FAST_TAG)) reentryFast += 1;
    if (tags.includes(REENTRY_SLOW_TAG)) reentrySlow += 1;
  }

  const { wins: winCount, losses: lossCount } = countWinsLossesFromRoi(
    tradingStats?.roi_distribution ?? null
  );

  const modeDistribution = countModeDistribution(trades);
  const archetype = inferArchetype(trades);

  const swapsCount = safeNum(tradingStats?.swaps_count);
  const tradesCount = swapsCount > 0 ? swapsCount : trades.length;

  return {
    wallet_address: walletAddress,
    timeframe,
    computed_at: new Date().toISOString(),

    trades_count: tradesCount,
    swaps_count: swapsCount,
    buy_count: safeNum(tradingStats?.buy_count),
    sell_count: safeNum(tradingStats?.sell_count),

    realized_pnl_usd: safeNum(totalStats?.realized_pnl_usd),
    unrealized_pnl_usd: safeNum(totalStats?.unrealized_pnl_usd),
    combined_pnl_usd: safeNum(totalStats?.combined_pnl_usd),
    realized_roi_pct: safeNum(totalStats?.realized_roi_percentage),
    combined_roi_pct: safeNum(totalStats?.combined_roi_percentage),

    total_buy_usd: safeNum(totalStats?.total_buy_usd),
    total_sell_usd: safeNum(totalStats?.total_sell_usd),

    winrate_pct: safeNum(totalStats?.winrate ?? tradingStats?.winrate),
    win_count: winCount,
    loss_count: lossCount,

    avg_holding_time_sec: Math.round(
      safeNum(totalStats?.average_holding_time_seconds)
    ),
    median_holding_time_sec: Math.round(
      safeNum(totalStats?.median_holding_time_seconds)
    ),
    consecutive_trading_days: safeNum(tradingStats?.consecutive_trading_days),

    avg_buy_amount_usd: safeNum(tradingStats?.average_buy_amount_usd),
    avg_sell_amount_usd: safeNum(tradingStats?.average_sell_amount_usd),

    roi_distribution: tradingStats?.roi_distribution ?? null,
    holding_distribution: tradingStats?.holding_distribution ?? null,

    by_hour_utc: byHour,
    by_day_of_week: byDay,
    by_venue: byVenue,
    by_size_band: bySize,

    r_multiple: computeRMultiple(trades),

    panic_sell_count: panicSells,
    panic_sell_rate_pct: safePct(panicSells, closedPositionsCount),
    paper_handed_count: 0,
    paper_handed_rate_pct: 0,
    bagheld_count: bagholds,
    bagheld_rate_pct: safePct(bagholds, closedPositionsCount),
    revenge_count: revenges,
    revenge_rate_pct: safePct(revenges, buyCount),
    oversized_count: oversizedAll,
    oversized_loss_count: oversizedLosses,
    oversized_loss_rate_pct: safePct(oversizedLosses, buyCount),
    reentry_fast_count: reentryFast,
    reentry_fast_rate_pct: safePct(reentryFast, buyCount),
    reentry_slow_count: reentrySlow,
    reentry_slow_rate_pct: safePct(reentrySlow, buyCount),

    pct_degen_mode_trades: modeDistribution.pct_degen,
    pct_conviction_mode_trades: modeDistribution.pct_conviction,
    inferred_archetype: archetype.archetype,
    inferred_archetype_confidence: archetype.confidence
  };
}

export {
  AMBIGUOUS_MODE,
  ARCHETYPE_DEGEN,
  ARCHETYPE_CONVICTION,
  ARCHETYPE_HYBRID,
  type ArchetypeLabel,
  type TradeMode
};
