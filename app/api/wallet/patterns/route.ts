import { NextResponse } from "next/server";

type TradeSide = "BUY" | "SELL";

type AnalysisTrade = {
  nativeSolAmount?: number;
  signature?: string;
  side?: TradeSide | null;
  timestamp?: number | null;
  tokenMint?: string | null;
  tokenSymbol?: string | null;
};

type Position = {
  buyAmount: number;
  buyTimestamp: number;
  sellAmount: number;
  sellTimestamp: number;
  tokenKey: string;
};

type PositionOutcome = Position & {
  holdTimeSeconds: number;
  pnlSol: number;
  sizeBucket: PositionSizeBucket;
  win: boolean;
};

type PositionSizeBucket = "small" | "medium" | "large";

const POSITION_BUCKETS: PositionSizeBucket[] = ["small", "medium", "large"];

function getPositionSizeBucket(amount: number): PositionSizeBucket {
  if (amount < 0.5) {
    return "small";
  }

  if (amount < 2) {
    return "medium";
  }

  return "large";
}

function getWinRate(wins: number, total: number) {
  return total === 0 ? 0 : (wins / total) * 100;
}

function average(values: number[]) {
  if (values.length === 0) {
    return 0;
  }

  return values.reduce((total, value) => total + value, 0) / values.length;
}

function getTokenKey(trade: AnalysisTrade) {
  return trade.tokenMint ?? trade.tokenSymbol ?? "unknown-token";
}

function getTimestamp(trade: AnalysisTrade) {
  return typeof trade.timestamp === "number" ? trade.timestamp : null;
}

function toSortedTrades(trades: AnalysisTrade[]) {
  return trades
    .filter((trade) => getTimestamp(trade) !== null)
    .toSorted((a, b) => (getTimestamp(a) ?? 0) - (getTimestamp(b) ?? 0));
}

function pairPositions(trades: AnalysisTrade[]) {
  const openBuys = new Map<string, AnalysisTrade[]>();
  const positions: Position[] = [];

  for (const trade of trades) {
    const timestamp = getTimestamp(trade);
    const amount = trade.nativeSolAmount ?? 0;

    if (!timestamp || amount <= 0 || !trade.side) {
      continue;
    }

    const tokenKey = getTokenKey(trade);

    if (trade.side === "BUY") {
      openBuys.set(tokenKey, [...(openBuys.get(tokenKey) ?? []), trade]);
      continue;
    }

    const buysForToken = openBuys.get(tokenKey) ?? [];
    const matchingBuy = buysForToken.shift();

    if (!matchingBuy) {
      continue;
    }

    openBuys.set(tokenKey, buysForToken);

    positions.push({
      buyAmount: matchingBuy.nativeSolAmount ?? 0,
      buyTimestamp: getTimestamp(matchingBuy) ?? timestamp,
      sellAmount: amount,
      sellTimestamp: timestamp,
      tokenKey
    });
  }

  return positions;
}

function toPositionOutcome(position: Position): PositionOutcome {
  const pnlSol = position.sellAmount - position.buyAmount;

  return {
    ...position,
    holdTimeSeconds: Math.max(0, position.sellTimestamp - position.buyTimestamp),
    pnlSol,
    sizeBucket: getPositionSizeBucket(position.buyAmount),
    win: pnlSol > 0
  };
}

function getWinRateByPositionSize(outcomes: PositionOutcome[]) {
  return Object.fromEntries(
    POSITION_BUCKETS.map((bucket) => {
      const bucketOutcomes = outcomes.filter(
        (outcome) => outcome.sizeBucket === bucket
      );
      const wins = bucketOutcomes.filter((outcome) => outcome.win).length;

      return [
        bucket,
        {
          total: bucketOutcomes.length,
          wins,
          winRate: getWinRate(wins, bucketOutcomes.length)
        }
      ];
    })
  );
}

function getRevengeTradingScore(
  sortedTrades: AnalysisTrade[],
  outcomes: PositionOutcome[]
) {
  const losingSellTimes = new Set(
    outcomes
      .filter((outcome) => !outcome.win)
      .map((outcome) => outcome.sellTimestamp)
  );
  let revengeTradeCount = 0;

  for (let index = 1; index < sortedTrades.length; index += 1) {
    const previousTrade = sortedTrades[index - 1];
    const currentTrade = sortedTrades[index];
    const previousTimestamp = getTimestamp(previousTrade);

    if (
      previousTimestamp &&
      losingSellTimes.has(previousTimestamp) &&
      (currentTrade.nativeSolAmount ?? 0) >
        (previousTrade.nativeSolAmount ?? 0)
    ) {
      revengeTradeCount += 1;
    }
  }

  return {
    count: revengeTradeCount,
    percentageOfTrades: getWinRate(revengeTradeCount, sortedTrades.length),
    totalTrades: sortedTrades.length
  };
}

function getAverageHoldTimes(outcomes: PositionOutcome[]) {
  const winningHoldTimes = outcomes
    .filter((outcome) => outcome.win)
    .map((outcome) => outcome.holdTimeSeconds);
  const losingHoldTimes = outcomes
    .filter((outcome) => !outcome.win)
    .map((outcome) => outcome.holdTimeSeconds);

  return {
    losingTradesSeconds: average(losingHoldTimes),
    winningTradesSeconds: average(winningHoldTimes)
  };
}

function getPanicSellRate(outcomes: PositionOutcome[]) {
  const panicSells = outcomes.filter(
    (outcome) => outcome.holdTimeSeconds <= 60
  ).length;

  return {
    panicSellCount: panicSells,
    percentageOfSells: getWinRate(panicSells, outcomes.length),
    totalSells: outcomes.length
  };
}

function getOvertradingDetection(sortedTrades: AnalysisTrade[]) {
  const hourCounts = new Map<string, number>();

  for (const trade of sortedTrades) {
    const timestamp = getTimestamp(trade);

    if (!timestamp) {
      continue;
    }

    const hour = new Date(timestamp * 1000).toISOString().slice(0, 13);
    hourCounts.set(hour, (hourCounts.get(hour) ?? 0) + 1);
  }

  const hours = [...hourCounts.entries()]
    .map(([hour, tradeCount]) => ({
      flagged: tradeCount > 10,
      hour,
      tradeCount
    }))
    .toSorted((a, b) => a.hour.localeCompare(b.hour));

  return {
    flaggedHours: hours.filter((hour) => hour.flagged),
    hours
  };
}

function getWinRateByHour(outcomes: PositionOutcome[]) {
  const hourStats = new Map<number, { total: number; wins: number }>();

  for (const outcome of outcomes) {
    const hour = new Date(outcome.sellTimestamp * 1000).getUTCHours();
    const stats = hourStats.get(hour) ?? { total: 0, wins: 0 };
    stats.total += 1;
    stats.wins += outcome.win ? 1 : 0;
    hourStats.set(hour, stats);
  }

  const hours = [...hourStats.entries()]
    .map(([hour, stats]) => ({
      hour,
      total: stats.total,
      wins: stats.wins,
      winRate: getWinRate(stats.wins, stats.total)
    }))
    .toSorted((a, b) => a.hour - b.hour);
  const byPerformance = [...hours].toSorted((a, b) => b.winRate - a.winRate);

  return {
    bestHour: byPerformance[0] ?? null,
    hours,
    worstHour: byPerformance.at(-1) ?? null
  };
}

function getNewTokenWinRate(outcomes: PositionOutcome[]) {
  const groups = {
    new: outcomes.filter((outcome) =>
      outcome.tokenKey.toLowerCase().includes("pump")
    ),
    old: outcomes.filter(
      (outcome) => !outcome.tokenKey.toLowerCase().includes("pump")
    )
  };

  return {
    new: {
      total: groups.new.length,
      wins: groups.new.filter((outcome) => outcome.win).length,
      winRate: getWinRate(
        groups.new.filter((outcome) => outcome.win).length,
        groups.new.length
      )
    },
    old: {
      total: groups.old.length,
      wins: groups.old.filter((outcome) => outcome.win).length,
      winRate: getWinRate(
        groups.old.filter((outcome) => outcome.win).length,
        groups.old.length
      )
    }
  };
}

function getBiggestWinLoss(outcomes: PositionOutcome[]) {
  if (outcomes.length === 0) {
    return {
      biggestLossSol: 0,
      biggestWinSol: 0
    };
  }

  return {
    biggestLossSol: Math.min(...outcomes.map((outcome) => outcome.pnlSol)),
    biggestWinSol: Math.max(...outcomes.map((outcome) => outcome.pnlSol))
  };
}

function getSessionStats(
  outcomes: PositionOutcome[],
  sessionStartTimestamp: number | null
) {
  const sessionOutcomes = sessionStartTimestamp
    ? outcomes.filter((outcome) => outcome.sellTimestamp >= sessionStartTimestamp)
    : outcomes;
  const biggestWinLoss = getBiggestWinLoss(sessionOutcomes);

  return {
    biggestLossSol: biggestWinLoss.biggestLossSol,
    biggestWinSol: biggestWinLoss.biggestWinSol,
    currentAverageHoldTimeSeconds: average(
      sessionOutcomes.map((outcome) => outcome.holdTimeSeconds)
    ),
    totalClosedPositions: sessionOutcomes.length
  };
}

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const address = requestUrl.searchParams.get("address");
  const sessionStart = requestUrl.searchParams.get("sessionStart");
  const sessionStartTimestamp = sessionStart
    ? Math.floor(new Date(sessionStart).getTime() / 1000)
    : null;

  if (!address) {
    return NextResponse.json(
      { error: "Missing required query parameter: address" },
      { status: 400 }
    );
  }

  const analysisUrl = new URL("/api/wallet/analysis", requestUrl);
  analysisUrl.searchParams.set("address", address);

  const response = await fetch(analysisUrl);
  const trades = (await response.json()) as AnalysisTrade[];

  if (!response.ok) {
    return NextResponse.json(trades, { status: response.status });
  }

  const sortedTrades = toSortedTrades(trades);
  const positions = pairPositions(sortedTrades);
  const outcomes = positions.map(toPositionOutcome);

  return NextResponse.json({
    address,
    generatedAt: new Date().toISOString(),
    patterns: {
      averageHoldTime: getAverageHoldTimes(outcomes),
      biggestWinLoss: getBiggestWinLoss(outcomes),
      newTokenVsOldTokenWinRate: getNewTokenWinRate(outcomes),
      overtradingDetection: getOvertradingDetection(sortedTrades),
      panicSellRate: getPanicSellRate(outcomes),
      revengeTradingScore: getRevengeTradingScore(sortedTrades, outcomes),
      sessionStats: getSessionStats(outcomes, sessionStartTimestamp),
      winRateByHourOfDay: getWinRateByHour(outcomes),
      winRateByPositionSize: getWinRateByPositionSize(outcomes)
    },
    totals: {
      closedPositions: outcomes.length,
      tradesAnalyzed: sortedTrades.length
    }
  });
}
