import type { PairableTrade, PairedTradeFields } from "./positionPairing";

export const PANIC_SELL_TAG = "panic_sell";
export const BAGHELD_TAG = "bagheld";
export const REVENGE_TAG = "revenge";
export const OVERSIZED_TAG = "oversized";
export const OVERSIZED_LOSS_TAG = "oversized_loss";
export const REENTRY_FAST_TAG = "reentry_on_loser_fast";
export const REENTRY_SLOW_TAG = "reentry_on_loser_slow";

export type TaggableTrade = PairableTrade &
  PairedTradeFields & {
    first_interaction?: boolean | null;
  };

export type TaggedTrade<T> = T & {
  mistake_tags: string[];
};

export type MistakeThresholds = {
  medianWinnerHoldSec: number | null;
  avgLoserHoldSec: number | null;
  p90BuyUsd: number | null;
  avgBuyUsd: number | null;
};

export type TagOptions = {
  bagheldHoldMultiplier?: number;
  bagheldLossThreshold?: number;
  revengeWindowSec?: number;
  revengeSizeMultiplier?: number;
  reentryFastWindowSec?: number;
};

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sorted[low];
  return sorted[low] + (rank - low) * (sorted[high] - sorted[low]);
}

export function computeMistakeThresholds(
  trades: TaggableTrade[]
): MistakeThresholds {
  const seenPositions = new Set<string>();
  const winnerHolds: number[] = [];
  const loserHolds: number[] = [];

  for (const t of trades) {
    if (!t.position_closed) continue;
    if (seenPositions.has(t.position_id)) continue;
    seenPositions.add(t.position_id);

    const pnl = t.realized_pnl_usd;
    const hold = t.hold_seconds;
    if (pnl === null || hold === null) continue;
    if (pnl > 0) winnerHolds.push(hold);
    if (pnl < 0) loserHolds.push(hold);
  }

  const buyUsds = trades
    .filter((t) => t.side === "BUY")
    .map((t) => t.sol_amount_usd);

  return {
    medianWinnerHoldSec: median(winnerHolds),
    avgLoserHoldSec: mean(loserHolds),
    p90BuyUsd: percentile(buyUsds, 90),
    avgBuyUsd: mean(buyUsds)
  };
}

export function tagMistakes<T extends TaggableTrade>(
  trades: T[],
  options: TagOptions = {}
): TaggedTrade<T>[] {
  const {
    bagheldHoldMultiplier = 2.0,
    bagheldLossThreshold = -0.4,
    revengeWindowSec = 600,
    revengeSizeMultiplier = 1.5,
    reentryFastWindowSec = 3600
  } = options;

  const thresholds = computeMistakeThresholds(trades);

  const result: TaggedTrade<T>[] = trades.map((t) => ({
    ...t,
    mistake_tags: []
  }));

  const positionTrades = new Map<string, TaggedTrade<T>[]>();
  for (const row of result) {
    const arr = positionTrades.get(row.position_id);
    if (arr) {
      arr.push(row);
    } else {
      positionTrades.set(row.position_id, [row]);
    }
  }

  const finalSellSignatures = new Set<string>();
  for (const [, rows] of positionTrades) {
    const sells = rows.filter((r) => r.side === "SELL");
    if (sells.length === 0) continue;
    const latestSell = sells.reduce((a, b) => (b.ts > a.ts ? b : a));
    finalSellSignatures.add(latestSell.signature);
  }

  const sortedResult = [...result].sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    return a.signature.localeCompare(b.signature);
  });

  let lastClosedLoserTs: number | null = null;
  const lastSellTsByToken = new Map<string, number>();
  const closedPnLByToken = new Map<string, number>();

  for (const row of sortedResult) {
    if (row.side === "BUY") {
      if (
        thresholds.p90BuyUsd !== null &&
        row.sol_amount_usd > thresholds.p90BuyUsd
      ) {
        row.mistake_tags.push(OVERSIZED_TAG);
      }

      if (
        thresholds.avgBuyUsd !== null &&
        lastClosedLoserTs !== null &&
        row.ts - lastClosedLoserTs <= revengeWindowSec &&
        row.sol_amount_usd > thresholds.avgBuyUsd * revengeSizeMultiplier
      ) {
        row.mistake_tags.push(REVENGE_TAG);
      }

      if (row.first_interaction === false) {
        const lastSell = lastSellTsByToken.get(row.token_mint);
        const priorPnL = closedPnLByToken.get(row.token_mint) ?? 0;
        if (lastSell !== undefined && priorPnL < 0) {
          if (row.ts - lastSell <= reentryFastWindowSec) {
            row.mistake_tags.push(REENTRY_FAST_TAG);
          } else {
            row.mistake_tags.push(REENTRY_SLOW_TAG);
          }
        }
      }
    } else if (row.side === "SELL") {
      lastSellTsByToken.set(row.token_mint, row.ts);

      if (finalSellSignatures.has(row.signature) && row.position_closed) {
        const pnlUsd = row.realized_pnl_usd ?? 0;
        const holdSec = row.hold_seconds ?? 0;

        if (
          pnlUsd < 0 &&
          thresholds.medianWinnerHoldSec !== null &&
          holdSec < thresholds.medianWinnerHoldSec
        ) {
          row.mistake_tags.push(PANIC_SELL_TAG);
        }

        if (
          pnlUsd < 0 &&
          thresholds.avgLoserHoldSec !== null &&
          holdSec > thresholds.avgLoserHoldSec * bagheldHoldMultiplier
        ) {
          const buys = (positionTrades.get(row.position_id) ?? []).filter(
            (r) => r.side === "BUY"
          );
          const totalBuyUsd = buys.reduce(
            (sum, b) => sum + b.sol_amount_usd,
            0
          );
          if (
            totalBuyUsd > 0 &&
            pnlUsd / totalBuyUsd <= bagheldLossThreshold
          ) {
            row.mistake_tags.push(BAGHELD_TAG);
          }
        }

        if (pnlUsd < 0 && thresholds.p90BuyUsd !== null) {
          const buys = (positionTrades.get(row.position_id) ?? []).filter(
            (r) => r.side === "BUY"
          );
          for (const buy of buys) {
            if (
              buy.sol_amount_usd > thresholds.p90BuyUsd &&
              !buy.mistake_tags.includes(OVERSIZED_LOSS_TAG)
            ) {
              buy.mistake_tags.push(OVERSIZED_LOSS_TAG);
            }
          }
        }

        closedPnLByToken.set(
          row.token_mint,
          (closedPnLByToken.get(row.token_mint) ?? 0) + pnlUsd
        );
        if (pnlUsd < 0) {
          lastClosedLoserTs = row.ts;
        }
      }
    }
  }

  return result;
}

export function summarizeMistakeCounts(
  tagged: TaggedTrade<TaggableTrade>[]
): Record<string, number> {
  const counts: Record<string, number> = {
    [PANIC_SELL_TAG]: 0,
    [BAGHELD_TAG]: 0,
    [REVENGE_TAG]: 0,
    [OVERSIZED_TAG]: 0,
    [OVERSIZED_LOSS_TAG]: 0,
    [REENTRY_FAST_TAG]: 0,
    [REENTRY_SLOW_TAG]: 0
  };

  for (const row of tagged) {
    for (const tag of row.mistake_tags) {
      counts[tag] = (counts[tag] ?? 0) + 1;
    }
  }

  return counts;
}
