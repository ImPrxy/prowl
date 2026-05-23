import { randomUUID } from "crypto";

export const POSITION_DUST_RATIO = 0.01;

export type PairableTrade = {
  signature: string;
  wallet_address: string;
  ts: number;
  block_slot?: number | null;
  token_mint: string;
  side: "BUY" | "SELL";
  token_amount: number;
  sol_amount: number;
  token_amount_usd: number;
  sol_amount_usd: number;
};

export type PairedTradeFields = {
  position_id: string;
  paired_signature: string | null;
  hold_seconds: number | null;
  realized_pnl_sol: number | null;
  realized_pnl_usd: number | null;
  position_closed: boolean;
};

export type PairedTrade = PairableTrade & PairedTradeFields;

export type PairOptions = {
  dustRatio?: number;
};

function groupKey(trade: PairableTrade): string {
  return `${trade.wallet_address}::${trade.token_mint}`;
}

function sortTrades<T extends PairableTrade>(trades: T[]): T[] {
  return [...trades].sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    const aBlock = a.block_slot ?? 0;
    const bBlock = b.block_slot ?? 0;
    if (aBlock !== bBlock) return aBlock - bBlock;
    return a.signature.localeCompare(b.signature);
  });
}

export function pairTrades<T extends PairableTrade>(
  trades: T[],
  options: PairOptions = {}
): (T & PairedTradeFields)[] {
  const dustRatio = options.dustRatio ?? POSITION_DUST_RATIO;

  const groups = new Map<string, T[]>();
  for (const trade of trades) {
    const key = groupKey(trade);
    const arr = groups.get(key);
    if (arr) {
      arr.push(trade);
    } else {
      groups.set(key, [trade]);
    }
  }

  const result: (T & PairedTradeFields)[] = [];

  for (const [, group] of groups) {
    const sorted = sortTrades(group);

    let currentPositionId: string | null = null;
    let balance = 0;
    let cumulativeBoughtTokens = 0;
    let totalBuySol = 0;
    let totalBuyUsd = 0;
    let totalSellSol = 0;
    let totalSellUsd = 0;
    let firstBuyTimestamp: number | null = null;
    let lastSellTimestamp: number | null = null;
    let positionRows: (T & PairedTradeFields)[] = [];

    const resetPosition = () => {
      currentPositionId = null;
      balance = 0;
      cumulativeBoughtTokens = 0;
      totalBuySol = 0;
      totalBuyUsd = 0;
      totalSellSol = 0;
      totalSellUsd = 0;
      firstBuyTimestamp = null;
      lastSellTimestamp = null;
      positionRows = [];
    };

    const closePosition = () => {
      if (positionRows.length === 0) {
        resetPosition();
        return;
      }
      const pnlSol = totalSellSol - totalBuySol;
      const pnlUsd = totalSellUsd - totalBuyUsd;
      const holdSeconds =
        lastSellTimestamp !== null && firstBuyTimestamp !== null
          ? lastSellTimestamp - firstBuyTimestamp
          : null;
      const firstBuy = positionRows.find((r) => r.side === "BUY");
      const lastSell = [...positionRows]
        .reverse()
        .find((r) => r.side === "SELL");

      // paired_signature is set on every row so any trade can navigate to its counterpart
      for (const row of positionRows) {
        if (row.side === "SELL" && firstBuy) {
          row.paired_signature = firstBuy.signature;
        } else if (row.side === "BUY" && lastSell) {
          row.paired_signature = lastSell.signature;
        }
      }

      // Only the closing SELL carries the realized totals and the closed flag.
      // BUYs and intermediate scale-out SELLs keep null pnl/hold and position_closed=false.
      // This way `count(*) where position_closed=true` equals the number of closed positions,
      // and `sum(realized_pnl_usd) where position_closed=true` is the true realized PnL.
      if (lastSell) {
        lastSell.realized_pnl_sol = pnlSol;
        lastSell.realized_pnl_usd = pnlUsd;
        lastSell.hold_seconds = holdSeconds;
        lastSell.position_closed = true;
      }
      resetPosition();
    };

    for (const trade of sorted) {
      if (trade.token_amount <= 0) continue;

      if (trade.side === "BUY") {
        if (currentPositionId === null) {
          currentPositionId = randomUUID();
          firstBuyTimestamp = trade.ts;
        }
        balance += trade.token_amount;
        cumulativeBoughtTokens += trade.token_amount;
        totalBuySol += trade.sol_amount;
        totalBuyUsd += trade.sol_amount_usd;

        const row: T & PairedTradeFields = {
          ...trade,
          position_id: currentPositionId,
          paired_signature: null,
          hold_seconds: null,
          realized_pnl_sol: null,
          realized_pnl_usd: null,
          position_closed: false
        };
        positionRows.push(row);
        result.push(row);
      } else {
        if (currentPositionId === null) {
          currentPositionId = randomUUID();
        }
        balance -= trade.token_amount;
        totalSellSol += trade.sol_amount;
        totalSellUsd += trade.sol_amount_usd;
        lastSellTimestamp = trade.ts;

        const row: T & PairedTradeFields = {
          ...trade,
          position_id: currentPositionId,
          paired_signature: null,
          hold_seconds: null,
          realized_pnl_sol: null,
          realized_pnl_usd: null,
          position_closed: false
        };
        positionRows.push(row);
        result.push(row);

        const isDust =
          cumulativeBoughtTokens > 0
            ? balance / cumulativeBoughtTokens <= dustRatio
            : balance <= 0;
        if (isDust) {
          closePosition();
        }
      }
    }
  }

  return result;
}

export function summarizePositions(paired: (PairableTrade & PairedTradeFields)[]) {
  const byPosition = new Map<
    string,
    {
      position_id: string;
      token_mint: string;
      wallet_address: string;
      opened_at: number;
      closed_at: number | null;
      hold_seconds: number | null;
      realized_pnl_sol: number | null;
      realized_pnl_usd: number | null;
      total_buy_sol: number;
      total_buy_usd: number;
      total_sell_sol: number;
      total_sell_usd: number;
      trade_count: number;
      position_closed: boolean;
    }
  >();

  for (const row of paired) {
    const existing = byPosition.get(row.position_id);
    if (!existing) {
      byPosition.set(row.position_id, {
        position_id: row.position_id,
        token_mint: row.token_mint,
        wallet_address: row.wallet_address,
        opened_at: row.ts,
        closed_at: row.position_closed ? row.ts : null,
        hold_seconds: row.hold_seconds,
        realized_pnl_sol: row.realized_pnl_sol,
        realized_pnl_usd: row.realized_pnl_usd,
        total_buy_sol: row.side === "BUY" ? row.sol_amount : 0,
        total_buy_usd: row.side === "BUY" ? row.sol_amount_usd : 0,
        total_sell_sol: row.side === "SELL" ? row.sol_amount : 0,
        total_sell_usd: row.side === "SELL" ? row.sol_amount_usd : 0,
        trade_count: 1,
        position_closed: row.position_closed
      });
      continue;
    }
    existing.opened_at = Math.min(existing.opened_at, row.ts);
    if (row.position_closed) {
      existing.closed_at = Math.max(existing.closed_at ?? 0, row.ts);
      existing.position_closed = true;
      existing.hold_seconds = row.hold_seconds;
      existing.realized_pnl_sol = row.realized_pnl_sol;
      existing.realized_pnl_usd = row.realized_pnl_usd;
    }
    if (row.side === "BUY") {
      existing.total_buy_sol += row.sol_amount;
      existing.total_buy_usd += row.sol_amount_usd;
    } else {
      existing.total_sell_sol += row.sol_amount;
      existing.total_sell_usd += row.sol_amount_usd;
    }
    existing.trade_count += 1;
  }

  return Array.from(byPosition.values());
}
