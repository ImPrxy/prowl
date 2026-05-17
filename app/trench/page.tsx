"use client";

import { Check, Pencil } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ProwlNavbar } from "../prowl-navbar";
import { createSupabaseClient } from "../supabase-client";
import { useWalletProfile } from "../wallet-profile-context";

type TradeEntry = {
  id: string;
  token: string;
  amountSol: number;
  pnlSol: number;
  side: "BUY" | "SELL";
  timestamp: Date;
  tokenAmount?: number | null;
};

type ClosedPosition = {
  closedAt: Date;
  loss: boolean;
  pnlSol: number;
  token: string;
  totalBuySol: number;
  totalSellSol: number;
  win: boolean;
};

type TokenPositionSummary = {
  closed: boolean;
  closedAt: Date | null;
  firstBuyAt: Date;
  pnlSol: number;
  remainingSolSpent: number;
  token: string;
  tokenAmountHeld: number | null;
  totalBuySol: number;
  totalSellSol: number;
};

type LiveTradeRow = {
  id?: number | string;
  signature: string;
  sol_amount: number | string | null;
  timestamp: string;
  token_amount?: number | string | null;
  token_symbol?: string | null;
  trade_type?: string | null;
  wallet_address: string;
};

type CurrentPosition = {
  heldSeconds: number;
  pnlPercent: number | null;
  solSpent: number;
  token: string;
  tokenAmount: number | null;
};

type TokenPrice = {
  priceNativeSol: number | null;
  unavailable: boolean;
};

type OwlWarning = {
  id: string;
  message: string;
  timestamp: Date;
};

type WalletPatterns = {
  patterns?: {
    buySizeStats?: {
      averageBuySizeSol?: number;
      buyCount?: number;
    };
    overtradingDetection?: {
      hours?: Array<{
        tradeCount?: number;
      }>;
    };
    winRateByPositionSize?: Record<
      string,
      {
        total?: number;
        winRate?: number;
        wins?: number;
      }
    >;
  };
  totals?: {
    closedPositions?: number;
    tradesAnalyzed?: number;
  };
};

type HistoricalAnalysisTrade = {
  nativeSolAmount?: number;
  side?: "BUY" | "SELL" | null;
  signature?: string;
  timestamp?: number | null;
  tokenSymbol?: string | null;
};

const POSITION_CLOSE_RATIO = 0.95;
const MAX_REALISTIC_PNL_PERCENT = 10_000;
const MIN_GLOBAL_HISTORICAL_CLOSED_POSITIONS = 10;
const MIN_OVERSIZED_ENTRY_HISTORY = 10;
const MIN_OVERSIZED_WIN_RATE_HISTORY = 15;
const MIN_SESSION_CLOSED_POSITIONS_FOR_WARNINGS = 5;

function formatTime(date: Date) {
  return new Intl.DateTimeFormat("en", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(date);
}

function formatWatchedAddress(address?: string) {
  if (!address) {
    return "No wallet selected";
  }

  if (address.length <= 12) {
    return address;
  }

  return `${address.slice(0, 4)}...${address.slice(-4)}`;
}

function getTradeToken(row: LiveTradeRow) {
  const tokenSymbol = row.token_symbol?.trim();

  if (tokenSymbol && tokenSymbol.toLowerCase() !== "unknown token") {
    return tokenSymbol;
  }

  return row.signature.slice(0, 8);
}

function getTradeSide(row: LiveTradeRow): "BUY" | "SELL" {
  return row.trade_type?.trim().toUpperCase() === "SELL" ? "SELL" : "BUY";
}

function getTradeAmount(row: LiveTradeRow) {
  const amount = Number(row.sol_amount);

  return Number.isFinite(amount) ? amount : 0;
}

function getTradeTokenAmount(row: LiveTradeRow) {
  const amount = Number(row.token_amount);

  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function parseLiveTrade(row: LiveTradeRow): TradeEntry {
  const side = getTradeSide(row);
  const amountSol = getTradeAmount(row);

  return {
    id: String(row.id ?? row.signature),
    token: getTradeToken(row),
    amountSol,
    pnlSol: side === "SELL" ? amountSol : -amountSol,
    side,
    timestamp: new Date(row.timestamp),
    tokenAmount: getTradeTokenAmount(row)
  };
}

function formatHeldTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;

  return `${minutes}m ${remainingSeconds}s`;
}

function getTokenPositionSummaries(trades: TradeEntry[]) {
  type ActivePosition = {
    buyTokenAmount: number;
    firstBuyAt: Date;
    lastSellAt: Date | null;
    sellTokenAmount: number;
    token: string;
    tokenAmountIsKnown: boolean;
    totalBuySol: number;
    totalSellSol: number;
  };

  const activePositionsByToken = new Map<string, ActivePosition>();
  const summaries: TokenPositionSummary[] = [];
  const sortedTrades = [...trades].sort(
    (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
  );

  const toPositionSummary = (
    position: ActivePosition,
    closed: boolean
  ): TokenPositionSummary => {
    const tokenAmountHeld = position.tokenAmountIsKnown
      ? Math.max(0, position.buyTokenAmount - position.sellTokenAmount)
      : null;

    return {
      closed,
      closedAt: closed ? position.lastSellAt : null,
      firstBuyAt: position.firstBuyAt,
      pnlSol: position.totalSellSol - position.totalBuySol,
      remainingSolSpent: Math.max(0, position.totalBuySol - position.totalSellSol),
      token: position.token,
      tokenAmountHeld,
      totalBuySol: position.totalBuySol,
      totalSellSol: position.totalSellSol
    };
  };

  const isPositionClosed = (position: ActivePosition) => {
    const closedBySol =
      position.totalSellSol >= position.totalBuySol * POSITION_CLOSE_RATIO;
    const closedByTokenAmount =
      position.tokenAmountIsKnown &&
      position.buyTokenAmount > 0 &&
      position.sellTokenAmount >= position.buyTokenAmount * POSITION_CLOSE_RATIO;
    const closedByUnknownTokenExit =
      !position.tokenAmountIsKnown && position.totalSellSol > 0;

    return closedBySol || closedByTokenAmount || closedByUnknownTokenExit;
  };

  for (const trade of sortedTrades) {
    if (trade.side === "BUY") {
      const position =
        activePositionsByToken.get(trade.token) ??
        {
          buyTokenAmount: 0,
          firstBuyAt: trade.timestamp,
          lastSellAt: null,
          sellTokenAmount: 0,
          token: trade.token,
          tokenAmountIsKnown: true,
          totalBuySol: 0,
          totalSellSol: 0
        };

      position.totalBuySol += trade.amountSol;
      if (typeof trade.tokenAmount === "number") {
        position.buyTokenAmount += trade.tokenAmount;
      } else {
        position.tokenAmountIsKnown = false;
      }

      activePositionsByToken.set(trade.token, position);
    } else {
      const position = activePositionsByToken.get(trade.token);

      if (!position) {
        continue;
      }

      position.totalSellSol += trade.amountSol;
      position.lastSellAt = trade.timestamp;
      if (typeof trade.tokenAmount === "number") {
        position.sellTokenAmount += trade.tokenAmount;
      }

      if (isPositionClosed(position)) {
        summaries.push(toPositionSummary(position, true));
        activePositionsByToken.delete(trade.token);
      } else {
        activePositionsByToken.set(trade.token, position);
      }
    }
  }

  for (const position of activePositionsByToken.values()) {
    summaries.push(toPositionSummary(position, false));
  }

  return summaries;
}

function buildOpenPositions(
  summaries: TokenPositionSummary[],
  prices: Record<string, TokenPrice>,
  now: Date
): CurrentPosition[] {
  return summaries
    .filter((summary) => !summary.closed)
    .map((summary) => {
      const tokenAmount = summary.tokenAmountHeld;
      const currentPriceSol = prices[summary.token]?.priceNativeSol ?? null;
      const currentTokenValueSol =
        tokenAmount && currentPriceSol ? tokenAmount * currentPriceSol : null;
      const rawPnlPercent =
        currentTokenValueSol !== null && summary.remainingSolSpent > 0
          ? ((currentTokenValueSol - summary.remainingSolSpent) /
              summary.remainingSolSpent) *
            100
          : null;
      const pnlPercent =
        rawPnlPercent !== null &&
        Math.abs(rawPnlPercent) <= MAX_REALISTIC_PNL_PERCENT
          ? rawPnlPercent
          : null;

      return {
        heldSeconds: Math.max(
          0,
          Math.floor((now.getTime() - summary.firstBuyAt.getTime()) / 1000)
        ),
        pnlPercent,
        solSpent: summary.remainingSolSpent,
        token: summary.token,
        tokenAmount
      };
    });
}

function getClosedPositions(summaries: TokenPositionSummary[]) {
  return summaries
    .filter((summary) => summary.closed)
    .map(
      (summary): ClosedPosition => ({
        closedAt: summary.closedAt ?? summary.firstBuyAt,
        loss: summary.pnlSol < 0,
        pnlSol: summary.pnlSol,
        token: summary.token,
        totalBuySol: summary.totalBuySol,
        totalSellSol: summary.totalSellSol,
        win: summary.pnlSol > 0
      })
    );
}

function average(values: number[]) {
  if (values.length === 0) {
    return 0;
  }

  return values.reduce((total, value) => total + value, 0) / values.length;
}

function standardDeviation(values: number[]) {
  if (values.length < 2) {
    return 0;
  }

  const mean = average(values);
  const variance = average(values.map((value) => (value - mean) ** 2));

  return Math.sqrt(variance);
}

function parseHistoricalTrade(trade: HistoricalAnalysisTrade): TradeEntry | null {
  const side = trade.side;
  const amountSol = Number(trade.nativeSolAmount);
  const timestamp = trade.timestamp;
  const token = trade.tokenSymbol?.trim();

  if (
    (side !== "BUY" && side !== "SELL") ||
    !Number.isFinite(amountSol) ||
    amountSol <= 0 ||
    typeof timestamp !== "number" ||
    !token
  ) {
    return null;
  }

  return {
    amountSol,
    id: trade.signature ?? `${token}-${timestamp}-${side}`,
    pnlSol: side === "SELL" ? amountSol : -amountSol,
    side,
    timestamp: new Date(timestamp * 1000),
    token
  };
}

export default function TrenchPage() {
  const { walletAddress } = useWalletProfile();
  const [trades, setTrades] = useState<TradeEntry[]>([]);
  const [warnings, setWarnings] = useState<OwlWarning[]>([]);
  const [activeWarning, setActiveWarning] = useState<OwlWarning>();
  const [isOwlAlerting, setIsOwlAlerting] = useState(false);
  const [isPollingActive, setIsPollingActive] = useState(false);
  const [watchedWalletAddress, setWatchedWalletAddress] = useState("");
  const [walletDraft, setWalletDraft] = useState("");
  const [isEditingWallet, setIsEditingWallet] = useState(false);
  const [sessionStartedAt, setSessionStartedAt] = useState(() => new Date());
  const [tokenPrices, setTokenPrices] = useState<Record<string, TokenPrice>>({});
  const [now, setNow] = useState(() => new Date());
  const [patterns, setPatterns] = useState<WalletPatterns>();
  const [historicalTrades, setHistoricalTrades] = useState<TradeEntry[]>([]);
  const warningTimerRef = useRef<number | undefined>(undefined);
  const patternsRef = useRef<WalletPatterns | undefined>(undefined);
  const historicalTradesRef = useRef<TradeEntry[]>([]);

  const positionSummaries = useMemo(
    () => getTokenPositionSummaries(trades),
    [trades]
  );
  const closedPositions = useMemo(
    () => getClosedPositions(positionSummaries),
    [positionSummaries]
  );
  const sessionPnl = closedPositions.reduce(
    (total, position) => total + position.pnlSol,
    0
  );
  const sessionWins = closedPositions.filter((position) => position.win).length;
  const sessionWinRate =
    closedPositions.length === 0
      ? 0
      : (sessionWins / closedPositions.length) * 100;
  const currentPositions = useMemo(
    () => buildOpenPositions(positionSummaries, tokenPrices, now),
    [now, positionSummaries, tokenPrices]
  );
  const openPositionTokens = useMemo(() => {
    return positionSummaries
      .filter((summary) => !summary.closed)
      .map((summary) => summary.token);
  }, [positionSummaries]);
  const openPositionTokenKey = openPositionTokens.join("|");

  useEffect(() => {
    patternsRef.current = patterns;
  }, [patterns]);

  useEffect(() => {
    historicalTradesRef.current = historicalTrades;
  }, [historicalTrades]);

  useEffect(() => {
    if (!watchedWalletAddress && walletAddress) {
      setWatchedWalletAddress(walletAddress);
      setWalletDraft(walletAddress);
      setSessionStartedAt(new Date());
    }
  }, [walletAddress, watchedWalletAddress]);

  const submitWatchedWallet = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const nextAddress = walletDraft.trim();

    if (!nextAddress) {
      return;
    }

    setWatchedWalletAddress(nextAddress);
    setWalletDraft(nextAddress);
    setIsEditingWallet(false);
    setSessionStartedAt(new Date());
  };

  const resetToConnectedWallet = () => {
    if (!walletAddress) {
      return;
    }

    setWatchedWalletAddress(walletAddress);
    setWalletDraft(walletAddress);
    setIsEditingWallet(false);
    setSessionStartedAt(new Date());
  };

  const restartSession = () => {
    setTrades([]);
    setTokenPrices({});
    setWarnings([]);
    setActiveWarning(undefined);
    setIsOwlAlerting(false);
    setSessionStartedAt(new Date());
  };

  const fireOwlWarning = (message: string) => {
    const warning = {
      id: crypto.randomUUID(),
      message,
      timestamp: new Date()
    };

    if (warningTimerRef.current) {
      window.clearTimeout(warningTimerRef.current);
    }

    setWarnings((currentWarnings) => [warning, ...currentWarnings].slice(0, 3));
    setActiveWarning(warning);
    setIsOwlAlerting(true);

    warningTimerRef.current = window.setTimeout(() => {
      setActiveWarning(undefined);
      setIsOwlAlerting(false);
    }, 8_000);
  };

  const getWarningForTrade = (
    trade: TradeEntry,
    previousTrades: TradeEntry[]
  ) => {
    const historicalTradesForWarnings = historicalTradesRef.current;
    const historicalClosedPositionsForWarnings = getClosedPositions(
      getTokenPositionSummaries(historicalTradesForWarnings)
    );
    const patternData = patternsRef.current;
    const historicalClosedCount = Math.max(
      historicalClosedPositionsForWarnings.length,
      Number(patternData?.totals?.closedPositions ?? 0)
    );
    const historicalTradeTotal = Math.max(
      historicalTradesForWarnings.length,
      Number(patternData?.totals?.tradesAnalyzed ?? 0),
      historicalClosedCount
    );
    const hasEnoughData = (minimumTrades: number) =>
      historicalClosedCount >= MIN_GLOBAL_HISTORICAL_CLOSED_POSITIONS &&
      historicalTradeTotal >= minimumTrades;

    if (!hasEnoughData(MIN_GLOBAL_HISTORICAL_CLOSED_POSITIONS)) {
      return null;
    }

    const historicalBuySizesForWarnings = historicalTradesForWarnings
      .filter((historicalTrade) => historicalTrade.side === "BUY")
      .map((historicalTrade) => historicalTrade.amountSol)
      .filter((amount) => amount > 0);
    const averageBuySize = average(historicalBuySizesForWarnings);
    const buySizeStandardDeviation = standardDeviation(
      historicalBuySizesForWarnings
    );
    const previousPositionSummaries = getTokenPositionSummaries(previousTrades);
    const previousClosedPositions = getClosedPositions(
      previousPositionSummaries
    ).sort((a, b) => b.closedAt.getTime() - a.closedAt.getTime());
    const nextTrades = [trade, ...previousTrades];
    const nextClosedPositions = getClosedPositions(
      getTokenPositionSummaries(nextTrades)
    );
    const nextSessionPnl = nextClosedPositions.reduce(
      (total, position) => total + position.pnlSol,
      0
    );

    if (
      trade.side === "BUY" &&
      hasEnoughData(MIN_OVERSIZED_ENTRY_HISTORY) &&
      historicalBuySizesForWarnings.length >= MIN_OVERSIZED_ENTRY_HISTORY &&
      averageBuySize > 0 &&
      buySizeStandardDeviation > 0 &&
      trade.amountSol > averageBuySize + buySizeStandardDeviation * 2
    ) {
      const overallWinRate =
        historicalClosedPositionsForWarnings.length === 0
          ? 0
          : (historicalClosedPositionsForWarnings.filter((position) => position.win)
              .length /
              historicalClosedPositionsForWarnings.length) *
            100;
      const largePositionStats =
        patternData?.patterns?.winRateByPositionSize?.large;
      const largePositionWinRate = Number(largePositionStats?.winRate);
      const largePositionSampleSize = Number(largePositionStats?.total ?? 0);

      if (
        hasEnoughData(MIN_OVERSIZED_WIN_RATE_HISTORY) &&
        largePositionSampleSize > 0 &&
        Number.isFinite(largePositionWinRate) &&
        largePositionWinRate < overallWinRate
      ) {
        return `This ${trade.amountSol.toFixed(2)} SOL entry is unusually large for you — oversized entries win ${largePositionWinRate.toFixed(1)}% vs ${overallWinRate.toFixed(1)}% overall`;
      }

      return `This ${trade.amountSol.toFixed(2)} SOL entry is more than 2 standard deviations above your usual ${averageBuySize.toFixed(2)} SOL size`;
    }

    const historicalLossOnThisToken =
      trade.side === "BUY" &&
      historicalClosedPositionsForWarnings.some(
        (position) => position.token === trade.token && position.loss
      );

    if (historicalLossOnThisToken) {
      return `You've bought ${trade.token} before and closed it at a loss`;
    }

    if (
      trade.side === "BUY" &&
      previousClosedPositions.length >= MIN_SESSION_CLOSED_POSITIONS_FOR_WARNINGS &&
      previousClosedPositions.slice(0, 3).every((position) => position.loss)
    ) {
      return "Possible revenge trade detected — your last 3 trades were losses";
    }

    const sessionMinutes = Math.max(
      1,
      (trade.timestamp.getTime() - sessionStartedAt.getTime()) / 60_000
    );
    const currentSessionTradesPerHour =
      (nextClosedPositions.length / sessionMinutes) * 60;
    const historicalTradesPerHour =
      patternData?.patterns?.overtradingDetection?.hours
        ? average(
            patternData.patterns.overtradingDetection.hours
              .map((hour) => Number(hour.tradeCount))
              .filter((count) => Number.isFinite(count) && count > 0)
          )
        : 0;

    if (
      trade.side === "SELL" &&
      nextClosedPositions.length > previousClosedPositions.length &&
      nextTrades.length >= MIN_SESSION_CLOSED_POSITIONS_FOR_WARNINGS &&
      nextClosedPositions.length >= MIN_SESSION_CLOSED_POSITIONS_FOR_WARNINGS &&
      historicalTradesPerHour > 0 &&
      currentSessionTradesPerHour > historicalTradesPerHour * 1.5
    ) {
      return `You've closed ${nextClosedPositions.length} trades in ${Math.round(sessionMinutes)} minutes — ${currentSessionTradesPerHour.toFixed(1)} trades/hour vs your ${historicalTradesPerHour.toFixed(1)} historical average`;
    }

    if (
      trade.side === "SELL" &&
      nextClosedPositions.length > previousClosedPositions.length &&
      nextClosedPositions.length >= MIN_SESSION_CLOSED_POSITIONS_FOR_WARNINGS &&
      nextSessionPnl < -5
    ) {
      return `You are down ${Math.abs(nextSessionPnl).toFixed(2)} SOL this session — consider taking a break`;
    }

    return null;
  };

  useEffect(() => {
    return () => {
      if (warningTimerRef.current) {
        window.clearTimeout(warningTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const timerId = window.setInterval(() => setNow(new Date()), 1_000);

    return () => window.clearInterval(timerId);
  }, []);

  useEffect(() => {
    const walletToQuery = watchedWalletAddress.trim();

    if (!walletToQuery) {
      setPatterns(undefined);
      setHistoricalTrades([]);
      return;
    }

    const controller = new AbortController();

    const fetchPatterns = async () => {
      try {
        const patternUrl = new URL("/api/wallet/patterns", window.location.origin);
        patternUrl.searchParams.set("address", walletToQuery);
        patternUrl.searchParams.set("sessionStart", sessionStartedAt.toISOString());

        const response = await fetch(patternUrl, {
          signal: controller.signal
        });
        const patternData = await response.json();

        if (!response.ok) {
          throw new Error(patternData?.error ?? "Failed to fetch wallet patterns.");
        }

        setPatterns(patternData as WalletPatterns);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }

        console.error("PATTERN CHECKER ERROR:", error);
      }
    };

    const fetchHistoricalTrades = async () => {
      try {
        const analysisUrl = new URL("/api/wallet/analysis", window.location.origin);
        analysisUrl.searchParams.set("address", walletToQuery);

        const response = await fetch(analysisUrl, {
          signal: controller.signal
        });
        const analysisData = await response.json();

        if (!response.ok) {
          throw new Error(
            analysisData?.error ?? "Failed to fetch historical trades."
          );
        }

        const parsedTrades = Array.isArray(analysisData)
          ? analysisData
              .map((trade) =>
                parseHistoricalTrade(trade as HistoricalAnalysisTrade)
              )
              .filter((trade): trade is TradeEntry => Boolean(trade))
          : [];

        setHistoricalTrades(parsedTrades);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }

        console.error("HISTORICAL TRADE CHECKER ERROR:", error);
        setHistoricalTrades([]);
      }
    };

    fetchPatterns();
    fetchHistoricalTrades();

    return () => controller.abort();
  }, [sessionStartedAt, watchedWalletAddress]);

  useEffect(() => {
    const walletToQuery = watchedWalletAddress.trim();

    if (!walletToQuery) {
      return;
    }

    const supabase = createSupabaseClient();

    const fetchCurrentSessionTrades = async () => {
      const { data, error } = await supabase
        .from("live_trades")
        .select(
          "wallet_address,token_symbol,sol_amount,trade_type,timestamp,signature"
        )
        .eq("wallet_address", walletToQuery)
        .order("timestamp", { ascending: false })
        .limit(50);

      if (error) {
        console.error("SUPABASE POSITIONS ERROR:", error);
        return;
      }

      const sessionTrades = ((data ?? []) as LiveTradeRow[])
        .map(parseLiveTrade)
        .filter((trade) => trade.timestamp >= sessionStartedAt);

      setTrades((currentTrades) => {
        const tradesById = new Map(
          [...currentTrades, ...sessionTrades].map((trade) => [trade.id, trade])
        );

        return [...tradesById.values()]
          .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
          .slice(0, 50);
      });
    };

    fetchCurrentSessionTrades();
  }, [sessionStartedAt, watchedWalletAddress]);

  useEffect(() => {
    const tokens = openPositionTokenKey ? openPositionTokenKey.split("|") : [];

    if (tokens.length === 0) {
      setTokenPrices({});
      return;
    }

    let isCancelled = false;

    const fetchTokenPrices = async () => {
      const priceEntries = await Promise.all(
        tokens.map(async (token) => {
          try {
            const response = await fetch(
              `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(
                token
              )}`
            );

            if (!response.ok) {
              throw new Error(`DexScreener returned ${response.status}`);
            }

            const result = await response.json();
            const pair = (result?.pairs ?? []).find(
              (dexPair: {
                chainId?: string;
                priceNative?: string;
                priceUsd?: string;
              }) =>
                dexPair.chainId?.toLowerCase() === "solana" &&
                dexPair.priceNative
            );
            const priceNativeSol = Number(pair?.priceNative);

            return [
              token,
              {
                priceNativeSol: Number.isFinite(priceNativeSol)
                  ? priceNativeSol
                  : null,
                unavailable: !Number.isFinite(priceNativeSol)
              }
            ] as const;
          } catch (error) {
            console.error("DEXSCREENER PRICE ERROR:", token, error);
            return [token, { priceNativeSol: null, unavailable: true }] as const;
          }
        })
      );

      if (!isCancelled) {
        setTokenPrices(Object.fromEntries(priceEntries));
      }
    };

    fetchTokenPrices();
    const intervalId = window.setInterval(fetchTokenPrices, 15_000);

    return () => {
      isCancelled = true;
      window.clearInterval(intervalId);
    };
  }, [openPositionTokenKey]);

  useEffect(() => {
    const walletToWatch = watchedWalletAddress.trim();
    setTrades([]);

    if (!walletToWatch) {
      setIsPollingActive(false);
      return;
    }

    console.log("CONNECTING wallet stream for wallet:", walletToWatch);

    const stream = new EventSource(
      `/api/wallet/stream?address=${encodeURIComponent(walletToWatch)}`
    );

    stream.addEventListener("ready", () => {
      setIsPollingActive(true);
    });

    stream.addEventListener("trade", (event) => {
      const trade = parseLiveTrade(JSON.parse(event.data) as LiveTradeRow);

      if (trade.timestamp < sessionStartedAt) {
        return;
      }

      setTrades((currentTrades) => {
        if (currentTrades.some((currentTrade) => currentTrade.id === trade.id)) {
          return currentTrades;
        }

        const warningMessage = getWarningForTrade(trade, currentTrades);

        if (warningMessage) {
          fireOwlWarning(warningMessage);
        }

        return [trade, ...currentTrades].slice(0, 50);
      });
    });

    stream.addEventListener("error", (event) => {
      console.error("WALLET STREAM ERROR:", event);
      setIsPollingActive(false);
    });

    return () => {
      setIsPollingActive(false);
      stream.close();
    };
  }, [sessionStartedAt, watchedWalletAddress]);

  return (
    <main className="trenchPage">
      <ProwlNavbar activePage="trench" />

      <section className="watchingWalletBar" aria-label="Watched wallet">
        {isEditingWallet ? (
          <form className="watchingWalletForm" onSubmit={submitWatchedWallet}>
            <label className="watchingWalletLabel" htmlFor="watchedWallet">
              Watching
            </label>
            <input
              autoFocus
              className="watchingWalletInput"
              id="watchedWallet"
              onChange={(event) => setWalletDraft(event.target.value)}
              placeholder="Paste wallet address"
              value={walletDraft}
            />
            <button className="watchingWalletConfirm" type="submit">
              <Check aria-hidden="true" size={14} />
              Confirm
            </button>
          </form>
        ) : (
          <div className="watchingWalletDisplay">
            <span>Watching: {formatWatchedAddress(watchedWalletAddress)}</span>
            <button
              aria-label="Edit watched wallet"
              className="watchingWalletEdit"
              onClick={() => {
                setWalletDraft(watchedWalletAddress);
                setIsEditingWallet(true);
              }}
              type="button"
            >
              <Pencil aria-hidden="true" size={14} />
            </button>
          </div>
        )}

        {walletAddress && watchedWalletAddress !== walletAddress ? (
          <button
            className="resetWatchedWallet"
            onClick={resetToConnectedWallet}
            type="button"
          >
            Reset to my wallet
          </button>
        ) : null}
      </section>

      <section className="trenchLayout">
        <section className="owlCompanionCard" aria-label="Owl companion">
          <div className="owlStage">
            {activeWarning ? (
              <div className="owlSpeechBubble">{activeWarning.message}</div>
            ) : null}
            <img
              alt="Prowl owl companion"
              className={isOwlAlerting ? "trenchOwl alerting" : "trenchOwl"}
              height="120"
              src="/ProwlLogoTRANSPARENT.png"
              width="120"
            />
          </div>

          <p className="watchingText">Watching your wallet...</p>

          <div className="sessionStatsGrid" aria-label="Current session stats">
            <article className="sessionStatCard">
              <p className="statLabel">Session PnL</p>
              <p
                className={
                  sessionPnl > 0
                    ? "statValue financialPositive"
                    : sessionPnl < 0
                      ? "statValue financialNegative"
                      : "statValue financialNeutral"
                }
              >
                {sessionPnl.toFixed(4)} SOL
              </p>
            </article>
            <article className="sessionStatCard">
              <p className="statLabel">Trades This Session</p>
              <p className="statValue">{closedPositions.length}</p>
            </article>
            <article className="sessionStatCard">
              <p className="statLabel">Session Win Rate</p>
              <p className="statValue">{sessionWinRate.toFixed(1)}%</p>
            </article>
          </div>

          <button
            className="restartSessionButton"
            onClick={restartSession}
            type="button"
          >
            Restart Session
          </button>
        </section>

        <section className="currentPositionsPanel" aria-label="Current positions">
          <div className="sectionHeader">
            <h2 className="sectionTitle">Current Positions</h2>
            <p className="sectionSubtitle">Open trades this session</p>
          </div>

          <div className="currentPositionsList">
            {currentPositions.length === 0 ? (
              <p className="emptyFeedText">No open positions right now.</p>
            ) : (
              currentPositions.map((position) => (
                <article className="currentPositionCard" key={position.token}>
                  <div className="currentPositionHeader">
                    <p className="tradeToken">{position.token}</p>
                    {position.pnlPercent === null ? (
                      <span className="positionPnl unavailable">
                        price unavailable
                      </span>
                    ) : (
                      <span
                        className={
                          position.pnlPercent >= 0
                            ? "positionPnl financialPositive"
                            : "positionPnl financialNegative"
                        }
                      >
                        {position.pnlPercent >= 0 ? "+" : ""}
                        {position.pnlPercent.toFixed(2)}%
                      </span>
                    )}
                  </div>
                  <div className="currentPositionMeta">
                    <span>{position.solSpent.toFixed(4)} SOL spent</span>
                    <span>Held {formatHeldTime(position.heldSeconds)}</span>
                  </div>
                </article>
              ))
            )}
          </div>
        </section>

        <section className="liveFeedPanel" aria-label="Live trade feed">
          <div className="sectionHeader">
            <div className="liveFeedTitle">
              <span
                className={isPollingActive ? "liveStatusDot active" : "liveStatusDot"}
                aria-hidden="true"
              />
              <h1 className="sectionTitle">Live Trade Feed</h1>
            </div>
            <p className="sectionSubtitle">Real-time wallet activity</p>
          </div>

          <div className="liveTradeList">
            {trades.length === 0 ? (
              <p className="emptyFeedText">
                No trades detected yet. Prowl is watching{" "}
                {formatWatchedAddress(watchedWalletAddress)}.
              </p>
            ) : (
              trades.map((trade) => (
                <article className="liveTradeEntry" key={trade.id}>
                  <div>
                    <p className="tradeToken">{trade.token}</p>
                    <p className="tradeDate">{formatTime(trade.timestamp)}</p>
                  </div>
                  <p
                    className={
                      trade.pnlSol > 0
                        ? "tradeAmount financialPositive"
                        : "tradeAmount financialNegative"
                    }
                  >
                    {trade.amountSol.toFixed(4)} SOL
                  </p>
                  <span
                    className={
                      trade.side === "BUY" ? "tradeBadge buy" : "tradeBadge sell"
                    }
                  >
                    {trade.side}
                  </span>
                </article>
              ))
            )}
          </div>

          <section className="warningsPanel" aria-label="Owl warnings">
            <div className="sectionHeader">
              <h2 className="sectionTitle">Owl Warnings</h2>
              <p className="sectionSubtitle">Last 3 alerts</p>
            </div>

            <div className="warningList">
              {warnings.length === 0 ? (
                <p className="emptyFeedText">No warnings yet.</p>
              ) : (
                warnings.map((warning) => (
                  <article className="warningItem" key={warning.id}>
                    <p>{warning.message}</p>
                    <time>{formatTime(warning.timestamp)}</time>
                  </article>
                ))
              )}
            </div>
          </section>
        </section>
      </section>
    </main>
  );
}
