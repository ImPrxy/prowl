"use client";

import { Check, Pencil } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { getMultipleTokenPrices } from "../../lib/jupiter";
import { ProwlNavbar } from "../prowl-navbar";
import { useWalletProfile } from "../wallet-profile-context";

type TradeEntry = {
  id: string;
  token: string;
  amountSol: number;
  pnlSol: number;
  side: "BUY" | "SELL";
  timestamp: Date;
  tokenAmount?: number | null;
  tokenMint?: string | null;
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
  tokenMint: string | null;
  totalBuySol: number;
  totalSellSol: number;
};

type LiveTradeRow = {
  id?: number | string;
  signature: string;
  sol_amount: number | string | null;
  timestamp: string;
  token_amount?: number | string | null;
  token_mint?: string | null;
  token_symbol?: string | null;
  trade_type?: string | null;
  wallet_address: string;
  session_id?: string | null;
  created_at?: string | null;
};

type CurrentPosition = {
  heldSeconds: number;
  pnlPercent: number | null;
  solSpent: number;
  token: string;
  tokenAmount: number | null;
  tokenMint: string | null;
};

type TokenPrice = {
  priceUsd: number | null;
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
/** When token amounts are unknown, require this much SOL back vs SOL spent before treating the position as closed (avoids "any dust sell closes" bugs). */
const UNKNOWN_TOKEN_SOL_EXIT_RATIO = 0.7;
const MAX_REALISTIC_PNL_PERCENT = 10_000;
const WSOL_MINT_ADDRESS = "So11111111111111111111111111111111111111112";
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

function getLiveTradeDedupeKey(row: LiveTradeRow) {
  const sig = row.signature?.trim();

  if (sig) {
    return sig;
  }

  const fallback = row.id != null && row.id !== "" ? String(row.id) : "";

  return fallback || `${row.wallet_address}-${row.timestamp}-${row.trade_type}`;
}

function parseLiveTrade(row: LiveTradeRow): TradeEntry {
  const side = getTradeSide(row);
  const amountSol = getTradeAmount(row);

  return {
    id: getLiveTradeDedupeKey(row),
    token: getTradeToken(row),
    amountSol,
    pnlSol: side === "SELL" ? amountSol : -amountSol,
    side,
    timestamp: new Date(row.timestamp),
    tokenAmount: getTradeTokenAmount(row),
    tokenMint: row.token_mint ?? null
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
    tokenMint: string | null;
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
      tokenMint: position.tokenMint,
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
      position.totalBuySol > 0 &&
      !position.tokenAmountIsKnown &&
      position.totalSellSol >=
        position.totalBuySol * UNKNOWN_TOKEN_SOL_EXIT_RATIO;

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
          tokenMint: trade.tokenMint ?? null,
          totalBuySol: 0,
          totalSellSol: 0
        };

      position.tokenMint ??= trade.tokenMint ?? null;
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
      position.tokenMint ??= trade.tokenMint ?? null;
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
  const solPriceUsd = prices[WSOL_MINT_ADDRESS]?.priceUsd ?? null;

  return summaries
    .filter((summary) => !summary.closed)
    .map((summary) => {
      const tokenAmount = summary.tokenAmountHeld;
      const currentPriceUsd = summary.tokenMint
        ? prices[summary.tokenMint]?.priceUsd ?? null
        : null;
      const currentTokenValueSol =
        tokenAmount && currentPriceUsd && solPriceUsd
          ? (tokenAmount * currentPriceUsd) / solPriceUsd
          : null;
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
        tokenAmount,
        tokenMint: summary.tokenMint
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
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessionStatus, setSessionStatus] = useState<
    "idle" | "active" | "ended"
  >("idle");
  const [sessionStartTime, setSessionStartTime] = useState<Date | null>(null);
  const [tokenPrices, setTokenPrices] = useState<Record<string, TokenPrice>>({});
  const [now, setNow] = useState(() => new Date());
  const [patterns, setPatterns] = useState<WalletPatterns>();
  const [historicalTrades, setHistoricalTrades] = useState<TradeEntry[]>([]);
  const warningTimerRef = useRef<number | undefined>(undefined);
  const patternsRef = useRef<WalletPatterns | undefined>(undefined);
  const historicalTradesRef = useRef<TradeEntry[]>([]);
  const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastTradeTimestampRef = useRef<string>("");
  /** Cursor for polling fallback. Tracks the most recent `created_at` seen so we only fetch genuinely new rows. */
  const lastSeenCreatedAtRef = useRef<string>("");
  const sessionIdRef = useRef<string | null>(null);
  const sessionStartedAtRef = useRef(sessionStartedAt);
  /** Dedupes Realtime/poll bursts synchronously (React state updates can lag behind repeated identical events). */
  const processedLiveTradeKeysRef = useRef(new Set<string>());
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
    const mintAddresses = positionSummaries
      .filter((summary) => !summary.closed)
      .map((summary) => summary.tokenMint)
      .filter((mint): mint is string => Boolean(mint));

    return [...new Set(mintAddresses)];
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
    processedLiveTradeKeysRef.current.clear();
    lastSeenCreatedAtRef.current = new Date().toISOString();
    setTrades([]);
    setTokenPrices({});
    setWarnings([]);
    setActiveWarning(undefined);
    setIsOwlAlerting(false);
    setSessionStartedAt(new Date());
  };

  const getSessionWalletAddress = () =>
    watchedWalletAddress.trim() || walletAddress || "";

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

  const addOwlMessage = (message: string) => {
    fireOwlWarning(message);
  };

  const generateSessionOpener = useCallback(async () => {
    const walletToQuery = getSessionWalletAddress();

    if (!walletToQuery) {
      addOwlMessage("Session open. Stay sharp, trade your plan. Good luck out there.");
      return;
    }

    try {
      const statsRes = await fetch(
        `/api/wallet/pnl?address=${encodeURIComponent(walletToQuery)}&period=1m`
      );
      const stats = await statsRes.json();
      const pnl = Number(stats?.data?.realized_pnl_usd ?? stats?.realized_pnl_usd ?? 0);
      const opener =
        pnl < -500
          ? `Session open. It's been a tough month — you're down $${Math.abs(pnl).toFixed(0)}. Today's a fresh start. Stick to your sizes and be selective with entries.`
          : pnl > 500
            ? `Session open. Good month so far — up $${pnl.toFixed(0)}. Don't get complacent. Same discipline that got you here.`
            : "Session open. Stay sharp, trade your plan. Good luck out there.";

      addOwlMessage(opener);
    } catch {
      addOwlMessage("Session open. Stay sharp, trade your plan. Good luck out there.");
    }
  }, [watchedWalletAddress, walletAddress]);

  const handleEndSession = useCallback(
    async (options?: { autoClosed?: boolean }) => {
      if (!sessionId) {
        return;
      }

      const walletToQuery = getSessionWalletAddress();

      try {
        const res = await fetch("/api/sessions/end", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId,
            walletAddress: walletToQuery
          })
        });
        const data = await res.json();

        setSessionStatus("ended");
        setSessionId(null);
        setSessionStartTime(null);
        sessionStorage.removeItem("prowl_session_id");
        setTrades([]);

        if (data.summary) {
          addOwlMessage(
            options?.autoClosed
              ? `${data.summary}\n\nSession auto-closed after 30 minutes of inactivity.`
              : data.summary
          );
        } else if (options?.autoClosed) {
          addOwlMessage(
            "Session auto-closed after 30 minutes of inactivity."
          );
        }
      } catch (endSessionError) {
        console.error("Failed to end session:", endSessionError);
        setSessionStatus("ended");
        setSessionId(null);
        setSessionStartTime(null);
        sessionStorage.removeItem("prowl_session_id");
        setTrades([]);
      }
    },
    [sessionId, watchedWalletAddress, walletAddress]
  );

  const handleStartSession = useCallback(async () => {
    const walletToQuery = getSessionWalletAddress();

    if (!walletToQuery) {
      return;
    }

    try {
      const res = await fetch("/api/sessions/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ walletAddress: walletToQuery })
      });
      const data = await res.json();

      if (!res.ok || !data.session?.id) {
        throw new Error("Failed to start session");
      }

      const startedAt = new Date(data.session.started_at ?? Date.now());

      setSessionId(data.session.id);
      setSessionStatus("active");
      setSessionStartTime(startedAt);
      setSessionStartedAt(startedAt);
      lastTradeTimestampRef.current = startedAt.toISOString();
      sessionStorage.setItem("prowl_session_id", data.session.id);

      processedLiveTradeKeysRef.current.clear();
      lastSeenCreatedAtRef.current = startedAt.toISOString();
      setTrades([]);
      setTokenPrices({});
      await generateSessionOpener();
    } catch (startSessionError) {
      console.error("Failed to start session:", startSessionError);
    }
  }, [generateSessionOpener, watchedWalletAddress, walletAddress]);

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
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    sessionStartedAtRef.current = sessionStartedAt;
  }, [sessionStartedAt]);

  useEffect(() => {
    const storedSessionId = sessionStorage.getItem("prowl_session_id");

    if (!storedSessionId) {
      return;
    }

    void supabase
      .from("sessions")
      .select("id, started_at, status")
      .eq("id", storedSessionId)
      .eq("status", "active")
      .single()
      .then(({ data, error }) => {
        if (error || !data) {
          sessionStorage.removeItem("prowl_session_id");
          return;
        }

        const startedAt = new Date(data.started_at);

        setSessionId(data.id);
        setSessionStatus("active");
        setSessionStartTime(startedAt);
        setSessionStartedAt(startedAt);
        lastTradeTimestampRef.current = data.started_at;
      });
  }, []);

  useEffect(() => {
    if (sessionStatus !== "active" || !sessionId) {
      return;
    }

    const interval = window.setInterval(() => {
      void (async () => {
        const { data: session } = await supabase
          .from("sessions")
          .select("last_activity_at")
          .eq("id", sessionId)
          .single();

        if (!session?.last_activity_at) {
          return;
        }

        const lastActivity = new Date(session.last_activity_at).getTime();
        const inactiveFor = Date.now() - lastActivity;
        const thirtyMinutes = 30 * 60 * 1000;

        if (inactiveFor > thirtyMinutes) {
          await handleEndSession({ autoClosed: true });
        }
      })();
    }, 60_000);

    return () => window.clearInterval(interval);
  }, [handleEndSession, sessionId, sessionStatus]);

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

    if (!walletToQuery || !sessionId) {
      return;
    }

    const fetchCurrentSessionTrades = async () => {
      const sessionStartIso = sessionStartedAt.toISOString();
      const { data, error } = await supabase
        .from("live_trades")
        .select(
          "wallet_address,token_symbol,sol_amount,trade_type,timestamp,signature,session_id"
        )
        .eq("wallet_address", walletToQuery)
        .or(
          `session_id.eq.${sessionId},and(session_id.is.null,timestamp.gte.${sessionStartIso})`
        )
        .order("timestamp", { ascending: false })
        .limit(50);

      if (error) {
        console.error("SUPABASE POSITIONS ERROR:", error);
        return;
      }

      for (const row of data ?? []) {
        const key = getLiveTradeDedupeKey(row as LiveTradeRow);

        if (key) {
          processedLiveTradeKeysRef.current.add(key);
        }
      }

      const sessionTrades = ((data ?? []) as LiveTradeRow[]).map(parseLiveTrade);
      const sessionBySig = new Map(sessionTrades.map((trade) => [trade.id, trade]));

      setTrades((currentTrades) => {
        const tradesById = new Map<string, TradeEntry>();

        for (const trade of currentTrades) {
          tradesById.set(trade.id, trade);
        }

        for (const trade of sessionBySig.values()) {
          tradesById.set(trade.id, trade);
        }

        return [...tradesById.values()]
          .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
          .slice(0, 50);
      });
    };

    fetchCurrentSessionTrades();
  }, [sessionId, sessionStartedAt, watchedWalletAddress]);

  useEffect(() => {
    const mintAddresses = openPositionTokenKey
      ? openPositionTokenKey.split("|")
      : [];

    if (mintAddresses.length === 0) {
      setTokenPrices({});
      return;
    }

    let isCancelled = false;

    const fetchTokenPrices = async () => {
      const prices = await getMultipleTokenPrices([
        ...new Set([...mintAddresses, WSOL_MINT_ADDRESS])
      ]);
      const priceEntries = Object.entries(prices).map(([mintAddress, price]) => [
        mintAddress,
        {
          priceUsd: price,
          unavailable: price === null
        }
      ]);

      if (!isCancelled) {
        setTokenPrices(Object.fromEntries(priceEntries));
      }
    };

    fetchTokenPrices();
    const intervalId = window.setInterval(fetchTokenPrices, 30_000);

    return () => {
      isCancelled = true;
      window.clearInterval(intervalId);
    };
  }, [openPositionTokenKey]);

  useEffect(() => {
    const streamWalletAddress = watchedWalletAddress.trim() || walletAddress;

    if (!streamWalletAddress) {
      setIsPollingActive(false);
      return;
    }

    const tradeBelongsToActiveSession = (
      trade: LiveTradeRow,
      currentSessionId: string
    ) => {
      if (trade.session_id === currentSessionId) {
        return true;
      }

      if (trade.session_id || !trade.timestamp) {
        return false;
      }

      return trade.timestamp >= sessionStartedAtRef.current.toISOString();
    };

    const handleNewTrade = (row: LiveTradeRow) => {
      const dedupeKey = getLiveTradeDedupeKey(row);

      if (!dedupeKey) {
        return;
      }

      if (processedLiveTradeKeysRef.current.has(dedupeKey)) {
        return;
      }

      processedLiveTradeKeysRef.current.add(dedupeKey);

      const trade = parseLiveTrade(row);

      console.log("Adding trade to feed:", trade);

      if (row.timestamp && row.timestamp > lastTradeTimestampRef.current) {
        lastTradeTimestampRef.current = row.timestamp;
      }

      setTrades((prev) => {
        if (prev.some((t) => t.id === trade.id)) {
          return prev;
        }

        const warningMessage = getWarningForTrade(trade, prev);

        if (warningMessage) {
          fireOwlWarning(warningMessage);
        }

        return [trade, ...prev].slice(0, 50);
      });
    };

    const channel = supabase
      .channel(`live-trades-${streamWalletAddress}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "live_trades"
        },
        (payload) => {
          const trade = payload.new as LiveTradeRow | undefined;
          console.log("Realtime event received:", trade);

          const currentSessionId = sessionIdRef.current;

          if (
            trade &&
            trade.wallet_address === streamWalletAddress &&
            currentSessionId &&
            tradeBelongsToActiveSession(trade, currentSessionId)
          ) {
            console.log("Trade matches wallet, handling:", trade);
            handleNewTrade(trade);
          }
        }
      )
      .subscribe((status) => {
        console.log("Realtime status:", status);
        setIsPollingActive(status === "SUBSCRIBED");
      });

    if (!lastSeenCreatedAtRef.current) {
      lastSeenCreatedAtRef.current = new Date().toISOString();
    }

    pollIntervalRef.current = setInterval(() => {
      void (async () => {
        const cursor = lastSeenCreatedAtRef.current || new Date().toISOString();
        const { data: newTrades, error: pollError } = await supabase
          .from("live_trades")
          .select("*")
          .eq("wallet_address", streamWalletAddress)
          .gt("created_at", cursor)
          .order("created_at", { ascending: true })
          .limit(50);

        if (pollError) {
          console.error("Live trades polling error:", pollError);
          return;
        }

        if (!newTrades || newTrades.length === 0) {
          return;
        }

        const currentSessionId = sessionIdRef.current;

        for (const row of newTrades as LiveTradeRow[]) {
          if (row.created_at && row.created_at > lastSeenCreatedAtRef.current) {
            lastSeenCreatedAtRef.current = row.created_at;
          }

          if (
            !currentSessionId ||
            !tradeBelongsToActiveSession(row, currentSessionId)
          ) {
            continue;
          }

          handleNewTrade(row);
        }
      })();
    }, 5000);

    return () => {
      processedLiveTradeKeysRef.current.clear();
      lastSeenCreatedAtRef.current = "";
      void supabase.removeChannel(channel);

      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }

      setIsPollingActive(false);
    };
  }, [walletAddress, watchedWalletAddress]);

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

          {sessionStatus === "idle" && (
            <button
              className="startSessionBtn"
              onClick={() => void handleStartSession()}
              type="button"
            >
              Start Session
            </button>
          )}

          {sessionStatus === "active" && (
            <div className="sessionControls">
              <div className="sessionLive">
                <span className="liveDot" aria-hidden="true" />
                Session Active
              </div>
              <button
                className="endSessionBtn"
                onClick={() => void handleEndSession()}
                type="button"
              >
                End Session
              </button>
            </div>
          )}

          {sessionStatus === "ended" && (
            <button
              className="startSessionBtn"
              onClick={() => void handleStartSession()}
              type="button"
            >
              New Session
            </button>
          )}
        </section>

        <section className="currentPositionsPanel" aria-label="Current positions">
          <div className="sectionHeader">
            <h2 className="sectionTitle">Current Positions</h2>
            <p className="sectionSubtitle">Open trades this session</p>
          </div>

          <div className="currentPositionsList">
            {sessionStatus !== "active" ? (
              <p className="emptyFeedText">
                Start a session to see your open positions.
              </p>
            ) : currentPositions.length === 0 ? (
              <p className="emptyFeedText">No open positions right now.</p>
            ) : (
              currentPositions.map((position) => (
                <article className="currentPositionCard" key={position.token}>
                  <div className="currentPositionHeader">
                    <p className="tradeToken">{position.token}</p>
                    {position.pnlPercent === null ? (
                      <span className="positionPnl unavailable">—</span>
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
            {sessionStatus !== "active" ? (
              <p className="emptyFeedText">
                Start a session to begin tracking your trades.
              </p>
            ) : trades.length === 0 ? (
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
