"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useWalletProfile } from "../wallet-profile-context";

type JsonRecord = Record<string, unknown>;

type TotalStats = {
  tokens_traded?: unknown;
  win_rate?: unknown;
  winrate?: unknown;
};

type TokenStats = {
  avg_buy_market_cap_usd?: unknown;
  first_trade?: unknown;
  holding_time_seconds?: unknown;
  token_symbol?: unknown;
  token_address?: unknown;
  average_sell_price?: unknown;
  avg_sell_market_cap_usd?: unknown;
  total_sell_amount?: unknown;
  last_trade?: unknown;
  total_buy_usd?: unknown;
  total_pnl_usd?: unknown;
  num_swaps?: unknown;
};

type Insight = {
  detail: ReactNode;
  iconBgColor: string;
  iconClass: string;
  iconColor: string;
  label: string;
  statColor?: string;
  statNumber: ReactNode;
  sub: string;
  title: string;
};

type PaperHandsData = {
  totalMissedGains: number;
  tradesAnalysed: number;
  totalTradesRequested: number;
  topJeet: {
    symbol: string;
    missedGains: number;
    sellMarketCap: number;
    peakMarketCap: number;
  } | null;
  rateLimited: boolean;
};

type TraderStyle = "degen" | "conviction" | "hybrid";

type PhantomProvider = {
  publicKey?: { toBase58: () => string };
};

type PaperHandsTrade = {
  average_sell_price: number;
  avg_sell_market_cap_usd: number;
  last_trade: number;
  token_address: string;
  token_symbol: string;
  total_pnl_usd: number;
  total_sell_amount: number;
};

type PaperHandsTradeResult = {
  missedGains: number;
  peakMarketCap: number;
  rateLimited: boolean;
  sellMarketCap: number;
  symbol: string;
  tradesAnalysed: number;
};

const MIN_BUCKET_SAMPLE_SIZE = 5;
const COINGECKO_ONCHAIN_BASE =
  "https://pro-api.coingecko.com/api/v3/onchain/networks/solana";
const PAPER_HANDS_BETWEEN_POOL_AND_OHLCV_DELAY_MS = 1_000;
const PAPER_HANDS_RETRY_DELAY_MS = 3_000;
const PAPER_HANDS_BATCH_DELAY_MS = 1_000;
const PAPER_HANDS_BATCH_SIZE = 5;
const PAPER_HANDS_MAX_TRADES = 15;

const TRADER_STYLES: Array<{
  description: string;
  id: TraderStyle;
  title: string;
}> = [
  {
    description:
      "New pairs warrior. Hunts narratives, in and out for quick profits.",
    id: "degen",
    title: "Degen"
  },
  {
    description:
      "Relaxed. Only hunts coins with longevity. Holds for massive profits.",
    id: "conviction",
    title: "Conviction"
  },
  {
    description: "The best of both worlds.",
    id: "hybrid",
    title: "Hybrid"
  }
];

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null;
}

function getNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function average(values: number[]) {
  if (values.length === 0) {
    return 0;
  }

  return values.reduce((total, value) => total + value, 0) / values.length;
}

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url: string, options: RequestInit) {
  const response = await fetch(url, options);

  if (response.status === 429) {
    await delay(PAPER_HANDS_RETRY_DELAY_MS);
    return fetch(url, options);
  }

  return response;
}

function getPeakPrice(candles: unknown) {
  if (!Array.isArray(candles)) {
    return null;
  }

  let peak = 0;

  for (const candle of candles) {
    if (!Array.isArray(candle)) {
      continue;
    }

    const high = getNumber(candle[2]);

    if (high !== null && high > peak) {
      peak = high;
    }
  }

  return peak > 0 ? peak : null;
}

function unwrapTotalStats(value: unknown): TotalStats {
  if (!isRecord(value)) {
    return {};
  }

  return isRecord(value.data) ? value.data : value;
}

function unwrapTokenStats(value: unknown): TokenStats[] {
  if (Array.isArray(value)) {
    return value as TokenStats[];
  }

  if (!isRecord(value)) {
    return [];
  }

  if (Array.isArray(value.data)) {
    return value.data as TokenStats[];
  }

  if (Array.isArray(value.tokens)) {
    return value.tokens as TokenStats[];
  }

  if (isRecord(value.data) && Array.isArray(value.data.items)) {
    return value.data.items as TokenStats[];
  }

  return [];
}

function getPnlUsd(token: TokenStats) {
  return getNumber(token.total_pnl_usd) ?? 0;
}

function getTotalPnlUsd(token: TokenStats) {
  return getNumber(token.total_pnl_usd);
}

function getHoldTimeSeconds(token: TokenStats) {
  return getNumber(token.holding_time_seconds) ?? 0;
}

function getTotalBuyUsd(token: TokenStats) {
  return getNumber(token.total_buy_usd) ?? 0;
}

function getTradeRecency(token: TokenStats) {
  return getNumber(token.first_trade) ?? 0;
}

function formatCurrencyAmount(value: number) {
  return Math.abs(value).toLocaleString("en", {
    maximumFractionDigits: 0,
    minimumFractionDigits: 0
  });
}

function formatMarketCap(value: number) {
  if (value >= 1_000_000) {
    return `$${(value / 1_000_000).toFixed(1)}M`;
  }

  if (value >= 1_000) {
    return `$${(value / 1_000).toFixed(1)}k`;
  }

  return `$${Math.round(value).toLocaleString("en")}`;
}

function formatDollars(value: number) {
  const absolute = Math.abs(value);

  if (absolute >= 1_000_000) {
    return `$${(value / 1_000_000).toFixed(1)}M`;
  }

  if (absolute >= 10_000) {
    return `$${(value / 1_000).toFixed(1)}k`;
  }

  return `$${Math.round(value).toLocaleString("en")}`;
}

function formatMC(value: number) {
  if (value >= 1_000_000) {
    return `$${(value / 1_000_000).toFixed(1)}M`;
  }

  if (value >= 1_000) {
    return `$${(value / 1_000).toFixed(0)}k`;
  }

  return `$${value.toFixed(0)}`;
}

function buildPaperHandsInsight(data: PaperHandsData): Insight | null {
  const missed = data.totalMissedGains;

  if (!Number.isFinite(missed) || missed <= 0) {
    return null;
  }

  const partialNote =
    data.rateLimited && data.tradesAnalysed < data.totalTradesRequested
      ? ` · Based on ${data.tradesAnalysed} of your ${data.totalTradesRequested} winning trades`
      : "";

  if (missed >= 100 && data.topJeet) {
    return createInsight(
      "PAPER HANDS",
      formatDollars(missed),
      `You left an estimated ${formatDollars(missed)} on the table this month`,
      `Biggest miss: ${data.topJeet.symbol} · ${formatMC(
        data.topJeet.sellMarketCap
      )} → ${formatMC(data.topJeet.peakMarketCap)}${partialNote}`,
      "#22c55e"
    );
  }

  return createInsight(
    "PAPER HANDS",
    formatDollars(missed),
    "You captured most of the upside on your winners this month",
    `Estimated ${formatDollars(missed)} left on the table — relatively disciplined exits${partialNote}`,
    "#22c55e"
  );
}

function getWalletAddress(publicKey?: { toBase58: () => string } | null) {
  if (publicKey) {
    return publicKey.toBase58();
  }

  if (typeof window === "undefined") {
    return "";
  }

  const phantomAddress = (
    window as Window & { solana?: PhantomProvider }
  ).solana?.publicKey?.toBase58();

  return phantomAddress ?? localStorage.getItem("prowl.walletAddress") ?? "";
}

const STAT_CARD_META: Record<
  string,
  {
    iconBgColor: string;
    iconClass: string;
    iconColor: string;
    title: string;
  }
> = {
  "HOW YOU HOLD": {
    iconBgColor: "rgba(251,146,60,0.1)",
    iconClass: "ti-clock",
    iconColor: "#fb923c",
    title: "Hold Rate"
  },
  "PANIC SELLING": {
    iconBgColor: "rgba(239,68,68,0.1)",
    iconClass: "ti-bolt",
    iconColor: "#ef4444",
    title: "Panic Sells"
  },
  "PAPER HANDS": {
    iconBgColor: "rgba(239,68,68,0.1)",
    iconClass: "ti-hand-stop",
    iconColor: "#ef4444",
    title: "Paper Hands"
  },
  "REVENGE TRADING": {
    iconBgColor: "rgba(239,68,68,0.1)",
    iconClass: "ti-refresh",
    iconColor: "#ef4444",
    title: "Revenge Trades"
  },
  "WHERE YOU ENTER": {
    iconBgColor: "rgba(99,102,241,0.1)",
    iconClass: "ti-crosshair",
    iconColor: "#6366f1",
    title: "Avg Entry"
  },
  "WHERE YOU PERFORM": {
    iconBgColor: "rgba(251,146,60,0.1)",
    iconClass: "ti-trophy",
    iconColor: "#fb923c",
    title: "Performance"
  },
  "YOUR EXTREMES": {
    iconBgColor: "rgba(34,197,94,0.1)",
    iconClass: "ti-power",
    iconColor: "#22c55e",
    title: "Extremes"
  },
  "YOUR WIN RATE": {
    iconBgColor: "rgba(34,197,94,0.1)",
    iconClass: "ti-trending-up",
    iconColor: "#22c55e",
    title: "Winrate"
  }
};

function createInsight(
  label: string,
  statNumber: ReactNode,
  detail: ReactNode,
  sub: string,
  statColor?: string
): Insight {
  const meta = STAT_CARD_META[label];

  return {
    detail,
    iconBgColor: meta?.iconBgColor ?? "rgba(19,19,20,0.08)",
    iconClass: meta?.iconClass ?? "ti-circle",
    iconColor: meta?.iconColor ?? "#131314",
    label,
    statColor,
    statNumber,
    sub,
    title: meta?.title ?? label
  };
}

function formatDurationCompact(seconds: number | null) {
  if (seconds === null) {
    return "—";
  }

  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.round(seconds % 60);

  return `${minutes}m ${remainingSeconds}s`;
}

function getPerformanceLabel(winRate: number) {
  if (winRate > 50) {
    return "Above Average";
  }

  if (winRate >= 30) {
    return "Average";
  }

  return "Below Average";
}

function buildInsights(totalStats: TotalStats, tokenData: TokenStats[]) {
  const tokensTradedTotal = getNumber(totalStats.tokens_traded) ?? tokenData.length;
  const winners = tokenData.filter(
    (token) => getPnlUsd(token) > 0 && getHoldTimeSeconds(token) > 0
  );
  const losers = tokenData.filter(
    (token) => getPnlUsd(token) < 0 && getHoldTimeSeconds(token) > 0
  );
  const validWinnerHoldTimes = winners.map(getHoldTimeSeconds);
  const validLoserHoldTimes = losers.map(getHoldTimeSeconds);
  const avgWinnerHoldTime =
    validWinnerHoldTimes.length > 0 ? average(validWinnerHoldTimes) : null;
  const avgLoserHoldTime =
    validLoserHoldTimes.length > 0 ? average(validLoserHoldTimes) : null;
  const pnlValues = tokenData
    .map(getTotalPnlUsd)
    .filter((pnl): pnl is number => pnl !== null && pnl !== 0);
  const winningPnlValues = pnlValues.filter((pnl) => pnl > 0);
  const losingPnlValues = pnlValues.filter((pnl) => pnl < 0);
  const perTokenWinRate =
    pnlValues.length === 0 ? 0 : (winningPnlValues.length / pnlValues.length) * 100;
  const biggestWin =
    winningPnlValues.length > 0 ? Math.max(...winningPnlValues) : 0;
  const biggestLoss =
    losingPnlValues.length > 0 ? Math.min(...losingPnlValues) : null;
  const simpleTrades = tokenData.filter((token) => {
    const swapCount = getNumber(token.num_swaps);

    return swapCount !== null && swapCount <= 2;
  });
  const simpleLosingTrades = simpleTrades.filter((token) => getPnlUsd(token) < 0);
  const panicSells = simpleTrades.filter(
    (token) =>
      getHoldTimeSeconds(token) < 60 &&
      getHoldTimeSeconds(token) > 0 &&
      getPnlUsd(token) < 0
  ).length;
  const panicSellRate =
    simpleLosingTrades.length > 0
      ? (panicSells / simpleLosingTrades.length) * 100
      : 0;
  console.log(
    "ALL tokens - winners:",
    tokenData.filter((token) => getPnlUsd(token) > 0).length
  );
  console.log(
    "ALL tokens - losers:",
    tokenData.filter((token) => getPnlUsd(token) < 0).length
  );
  console.log("ALL tokens - total:", tokenData.length);
  const small = tokenData.filter((token) => getTotalBuyUsd(token) < 100);
  const medium = tokenData.filter((token) => {
    const buyUsd = getTotalBuyUsd(token);
    return buyUsd >= 100 && buyUsd <= 500;
  });
  const large = tokenData.filter((token) => getTotalBuyUsd(token) > 500);
  const getBucketStats = (bucket: TokenStats[]) => {
    if (bucket.length < MIN_BUCKET_SAMPLE_SIZE) {
      return null;
    }

    const wins = bucket.filter((token) => getPnlUsd(token) > 0).length;
    const losses = bucket.filter((token) => getPnlUsd(token) < 0).length;
    const winRate = ((wins / bucket.length) * 100).toFixed(1);

    console.log(
      `Bucket size: ${bucket.length}, wins: ${wins}, losses: ${losses}, rate: ${winRate}%`
    );

    return { count: bucket.length, winRate };
  };
  const smallStats = getBucketStats(small);
  const mediumStats = getBucketStats(medium);
  const largeStats = getBucketStats(large);
  const validBuckets = [
    { label: "small", range: "under $100", stats: smallStats },
    { label: "medium", range: "$100-$500", stats: mediumStats },
    { label: "large", range: "over $500", stats: largeStats }
  ].filter(
    (
      bucket
    ): bucket is {
      label: string;
      range: string;
      stats: { count: number; winRate: string };
    } => bucket.stats !== null
  );
  const bestBucket =
    validBuckets.length === 0
      ? null
      : validBuckets.reduce((best, bucket) =>
          Number.parseFloat(best.stats.winRate) >
          Number.parseFloat(bucket.stats.winRate)
            ? best
            : bucket
        );
  const worstBucket =
    validBuckets.length === 0
      ? null
      : validBuckets.reduce((worst, bucket) =>
          Number.parseFloat(worst.stats.winRate) <
          Number.parseFloat(bucket.stats.winRate)
            ? worst
            : bucket
        );
  const sortedEntryMarketCaps = tokenData
    .map((token) => getNumber(token.avg_buy_market_cap_usd))
    .filter((marketCap): marketCap is number => marketCap !== null && marketCap > 0)
    .sort((a, b) => a - b);
  const medianEntryMarketCap =
    sortedEntryMarketCaps.length === 0
      ? null
      : sortedEntryMarketCaps.length % 2 === 0
        ? (sortedEntryMarketCaps[sortedEntryMarketCaps.length / 2 - 1] +
            sortedEntryMarketCaps[sortedEntryMarketCaps.length / 2]) /
          2
        : sortedEntryMarketCaps[Math.floor(sortedEntryMarketCaps.length / 2)];
  const entryStatNumber =
    medianEntryMarketCap === null ? "—" : formatMarketCap(medianEntryMarketCap);
  const entryDetail =
    medianEntryMarketCap === null
      ? "Prowl needs market cap data before it can judge your entries."
      : medianEntryMarketCap < 50_000
        ? `You hunt early — average entry at ${formatMarketCap(
            medianEntryMarketCap
          )} market cap`
        : medianEntryMarketCap <= 500_000
          ? `You enter at mid-cap — average ${formatMarketCap(
              medianEntryMarketCap
            )} market cap`
          : `You buy late — average entry at ${formatMarketCap(
              medianEntryMarketCap
            )} market cap`;
  const entrySubtext =
    medianEntryMarketCap === null
      ? "Come back once your entries have market cap data."
      : medianEntryMarketCap < 50_000
        ? "High risk, high reward. You like finding things before they move."
        : medianEntryMarketCap <= 500_000
          ? "Balanced risk. You wait for some confirmation before entering."
          : "You prefer safety over upside. Earlier entries could improve your ROI.";
  const chronological = [...tokenData].sort(
    (a, b) => getTradeRecency(a) - getTradeRecency(b)
  );
  let revengeCount = 0;
  let eligibleSequences = 0;

  for (let index = 0; index < chronological.length - 1; index += 1) {
    const current = chronological[index];
    const next = chronological[index + 1];

    if (getPnlUsd(current) < 0) {
      eligibleSequences += 1;

      if (getTotalBuyUsd(next) > getTotalBuyUsd(current) * 1.5) {
        revengeCount += 1;
      }
    }
  }

  const revengeRate =
    eligibleSequences > 0 ? ((revengeCount / eligibleSequences) * 100).toFixed(1) : "0";
  const hasRevengeTradingTendency = Number.parseFloat(revengeRate) > 25;
  const winRateText = `${perTokenWinRate.toFixed(1)}%`;
  const winRateColor =
    perTokenWinRate > 50 ? "#22c55e" : perTokenWinRate < 30 ? "#ef4444" : undefined;
  const winnerHold = formatDurationCompact(avgWinnerHoldTime);
  const loserHold = formatDurationCompact(avgLoserHoldTime);
  const bestBucketWinRate = bestBucket
    ? Number.parseFloat(bestBucket.stats.winRate)
    : 0;
  const performanceStat = bestBucket
    ? getPerformanceLabel(bestBucketWinRate)
    : "Not Enough Data";
  const performanceDetail = bestBucket
    ? `Your win rate is highest on ${bestBucket.label} positions`
    : "Prowl needs more position size data to compare buckets";
  const performanceSubtext =
    bestBucket && worstBucket
      ? `${bestBucket.stats.winRate}% win rate on ${bestBucket.label} entries vs ${worstBucket.stats.winRate}% on ${worstBucket.label} ones`
      : bestBucket
        ? `${bestBucket.stats.winRate}% win rate when you size ${bestBucket.range}`
        : "Trade more positions to unlock this pattern.";
  const panicRateText = `${panicSellRate.toFixed(1)}%`;
  const revengeRateValue = Number.parseFloat(revengeRate);
  const biggestWinText = `+$${formatCurrencyAmount(Math.max(0, biggestWin))}`;
  const biggestLossText =
    biggestLoss === null ? "No losses" : `-$${formatCurrencyAmount(biggestLoss)}`;

  return [
    createInsight(
      "YOUR WIN RATE",
      winRateText,
      `${winningPnlValues.length} / ${pnlValues.length} trades profitable`,
      `Across ${tokensTradedTotal.toLocaleString(
        "en"
      )} tokens in the last 30 days`,
      winRateColor
    ),
    createInsight(
      "HOW YOU HOLD",
      winnerHold,
      losers.length === 0
        ? `You hold winners for ${winnerHold}`
        : `You hold winners for ${winnerHold} and cut losers at ${loserHold}`,
      losers.length === 0
        ? "No losing trades to compare against yet — come back as your history grows"
        : avgWinnerHoldTime !== null &&
            avgLoserHoldTime !== null &&
            avgWinnerHoldTime < avgLoserHoldTime
          ? "You're cutting winners early and holding losers too long"
          : "You're letting winners run — that's disciplined"
    ),
    createInsight(
      "WHERE YOU PERFORM",
      performanceStat,
      performanceDetail,
      performanceSubtext
    ),
    createInsight("WHERE YOU ENTER", entryStatNumber, entryDetail, entrySubtext),
    createInsight(
      "PANIC SELLING",
      panicRateText,
      `${panicRateText} of your losses are closed in under 60 seconds`,
      "Based on single-entry trades only",
      panicSellRate > 30 ? "#ef4444" : undefined
    ),
    createInsight(
      "REVENGE TRADING",
      `${revengeRate}%`,
      hasRevengeTradingTendency
        ? `You sized up significantly after losses ${revengeRate}% of the time`
        : "Your position sizing stays controlled after losses",
      `${revengeCount} times out of ${eligibleSequences} losses, your next trade was 50%+ larger`,
      revengeRateValue > 25 ? "#ef4444" : undefined
    ),
    createInsight(
      "YOUR EXTREMES",
      <>
        <span className="positiveStat">{biggestWinText}</span>
        <span className="negativeStat">{biggestLossText}</span>
      </>,
      <>
        Best trade: <span className="positiveStat">{biggestWinText}</span> · Worst trade:{" "}
        {biggestLoss === null ? (
          biggestLossText
        ) : (
          <span className="negativeStat">{biggestLossText}</span>
        )}
      </>,
      "This is your range. The goal is to make the left number happen more."
    )
  ];
}

export default function OnboardingPage() {
  const router = useRouter();
  const { publicKey } = useWallet();
  const { walletAddress: profileWalletAddress } = useWalletProfile();
  const walletAddress = useMemo(
    () => profileWalletAddress ?? getWalletAddress(publicKey),
    [profileWalletAddress, publicKey]
  );

  const [isLoading, setIsLoading] = useState(true);
  const [loadingProgress, setLoadingProgress] = useState(0);
  const [loadingStage, setLoadingStage] = useState("Connecting to wallet...");
  const [insights, setInsights] = useState<Insight[]>([]);
  const [selectionMessage, setSelectionMessage] = useState("");
  const [selectedStyle, setSelectedStyle] = useState<TraderStyle>();
  const [isSaving, setIsSaving] = useState(false);
  // Tracks the /api/wallet/baseline/refresh POST that we fire at the start
  // of onboarding. We don't block the loading UI on it; instead we await it
  // right before navigating to the dashboard so the user lands on a page
  // with wallet_baselines and wallet_trades_historical already populated.
  const baselineRefreshPromiseRef = useRef<Promise<void> | null>(null);

  // Data fetch — awaits ALL data (Cielo + paper hands) before setting insights
  useEffect(() => {
    if (!walletAddress) {
      setSelectionMessage(
        "We couldn't read your full history yet — connect again later for deeper insights."
      );
      setIsLoading(false);
      return;
    }

    const controller = new AbortController();

    const runPaperHandsAnalysis = async (
      tokenData: TokenStats[],
      signal: AbortSignal
    ): Promise<Insight | null> => {
      try {
        const winningTrades = tokenData
          .filter((token) => {
            const pnl = getNumber(token.total_pnl_usd);
            return pnl !== null && pnl > 0;
          })
          .sort(
            (a, b) =>
              (getNumber(b.total_pnl_usd) ?? 0) -
              (getNumber(a.total_pnl_usd) ?? 0)
          )
          .slice(0, PAPER_HANDS_MAX_TRADES)
          .map((token) => ({
            token_address:
              typeof token.token_address === "string"
                ? token.token_address
                : "",
            token_symbol:
              typeof token.token_symbol === "string"
                ? token.token_symbol
                : "",
            average_sell_price: getNumber(token.average_sell_price) ?? 0,
            avg_sell_market_cap_usd:
              getNumber(token.avg_sell_market_cap_usd) ?? 0,
            total_sell_amount: getNumber(token.total_sell_amount) ?? 0,
            last_trade: getNumber(token.last_trade) ?? 0,
            total_pnl_usd: getNumber(token.total_pnl_usd) ?? 0
          }))
          .filter(
            (trade) =>
              trade.token_address &&
              trade.average_sell_price > 0 &&
              trade.avg_sell_market_cap_usd > 0 &&
              trade.total_sell_amount > 0 &&
              trade.last_trade > 0
          );

        if (winningTrades.length === 0) {
          setLoadingProgress(100);
          return null;
        }

        const apiKey = process.env.NEXT_PUBLIC_COINGECKO_API_KEY;

        if (!apiKey) {
          setLoadingProgress(100);
          return null;
        }

        let tradesProcessed = 0;
        const totalTrades = winningTrades.length;
        const updatePaperHandsProgress = () => {
          tradesProcessed += 1;
          setLoadingProgress(
            Math.min(100, 50 + Math.round((50 / totalTrades) * tradesProcessed))
          );
          setLoadingStage("Calculating your paperhands...");
        };

        const processOneTrade = async (
          trade: PaperHandsTrade
        ): Promise<PaperHandsTradeResult | null> => {
          const poolResponse = await fetchWithRetry(
            `${COINGECKO_ONCHAIN_BASE}/tokens/${encodeURIComponent(
              trade.token_address
            )}/pools?page=1`,
            {
              cache: "no-store",
              headers: {
                Accept: "application/json",
                "x-cg-pro-api-key": apiKey
              },
              signal
            }
          );

          if (poolResponse.status === 429) {
            return {
              missedGains: 0,
              peakMarketCap: 0,
              rateLimited: true,
              sellMarketCap: trade.avg_sell_market_cap_usd,
              symbol: trade.token_symbol || "Unknown",
              tradesAnalysed: 0
            };
          }

          if (!poolResponse.ok) {
            return null;
          }

          const poolData = await poolResponse.json();
          console.log(
            "CoinGecko pool response sample:",
            JSON.stringify(poolData?.data?.[0], null, 2)
          );
          const poolAddress =
            typeof poolData?.data?.[0]?.attributes?.address === "string"
              ? poolData.data[0].attributes.address
              : null;

          if (!poolAddress) {
            return null;
          }

          await delay(PAPER_HANDS_BETWEEN_POOL_AND_OHLCV_DELAY_MS);

          const ohlcvResponse = await fetchWithRetry(
            `${COINGECKO_ONCHAIN_BASE}/pools/${encodeURIComponent(
              poolAddress
            )}/ohlcv/hour?after_timestamp=${trade.last_trade}&limit=1000`,
            {
              cache: "no-store",
              headers: {
                Accept: "application/json",
                "x-cg-pro-api-key": apiKey
              },
              signal
            }
          );
          console.log(
            `${trade.token_symbol} OHLCV response status:`,
            ohlcvResponse.status
          );

          if (ohlcvResponse.status === 429) {
            return {
              missedGains: 0,
              peakMarketCap: 0,
              rateLimited: true,
              sellMarketCap: trade.avg_sell_market_cap_usd,
              symbol: trade.token_symbol || "Unknown",
              tradesAnalysed: 0
            };
          }

          if (!ohlcvResponse.ok) {
            return null;
          }

          const ohlcvData = await ohlcvResponse.json();
          console.log(
            `${trade.token_symbol} raw OHLCV keys:`,
            Object.keys(ohlcvData?.data?.attributes || {})
          );
          const candles = ohlcvData?.data?.attributes?.ohlcv_list || [];
          const peakPrice = getPeakPrice(candles);
          console.log(`${trade.token_symbol} candles count:`, candles.length);

          if (candles.length > 0) {
            console.log(`${trade.token_symbol} first candle:`, candles[0]);
            console.log(`${trade.token_symbol} peak price found:`, peakPrice);
            console.log(
              `${trade.token_symbol} your sell price:`,
              trade.average_sell_price
            );
            console.log(
              `${trade.token_symbol} peak > sell?:`,
              peakPrice !== null && peakPrice > trade.average_sell_price
            );
          }

          if (candles.length === 0) {
            console.log(
              `${trade.token_symbol} - no candles returned, after_timestamp:`,
              trade.last_trade
            );
          }

          if (peakPrice === null || peakPrice <= trade.average_sell_price) {
            return {
              missedGains: 0,
              peakMarketCap: 0,
              rateLimited: false,
              sellMarketCap: trade.avg_sell_market_cap_usd,
              symbol: trade.token_symbol || "Unknown",
              tradesAnalysed: 1
            };
          }

          const missedGains =
            (peakPrice - trade.average_sell_price) * trade.total_sell_amount;
          const priceRatio = peakPrice / trade.average_sell_price;
          const peakMarketCap = trade.avg_sell_market_cap_usd * priceRatio;

          if (
            !Number.isFinite(missedGains) ||
            missedGains <= 0 ||
            !Number.isFinite(peakMarketCap) ||
            peakMarketCap <= 0
          ) {
            return {
              missedGains: 0,
              peakMarketCap: 0,
              rateLimited: false,
              sellMarketCap: trade.avg_sell_market_cap_usd,
              symbol: trade.token_symbol || "Unknown",
              tradesAnalysed: 1
            };
          }

          return {
            missedGains,
            peakMarketCap,
            rateLimited: false,
            sellMarketCap: trade.avg_sell_market_cap_usd,
            symbol: trade.token_symbol || "Unknown",
            tradesAnalysed: 1
          };
        };

        const processBatch = (trades: PaperHandsTrade[]) =>
          Promise.all(
            trades.map((trade) =>
              processOneTrade(trade).finally(updatePaperHandsProgress)
            )
          );

        let totalMissedGains = 0;
        let tradesAnalysed = 0;
        let rateLimited = false;
        let topJeet: PaperHandsData["topJeet"] = null;

        for (
          let index = 0;
          index < winningTrades.length;
          index += PAPER_HANDS_BATCH_SIZE
        ) {
          const batch = winningTrades.slice(index, index + PAPER_HANDS_BATCH_SIZE);
          const results = await processBatch(batch);

          for (const result of results) {
            if (!result) {
              continue;
            }

            if (result.rateLimited) {
              rateLimited = true;
            }

            tradesAnalysed += result.tradesAnalysed;
            totalMissedGains += result.missedGains;

            if (
              result.missedGains > 0 &&
              (!topJeet || result.missedGains > topJeet.missedGains)
            ) {
              topJeet = {
                symbol: result.symbol,
                missedGains: result.missedGains,
                sellMarketCap: result.sellMarketCap,
                peakMarketCap: result.peakMarketCap
              };
            }
          }

          if (index + PAPER_HANDS_BATCH_SIZE < winningTrades.length) {
            await delay(PAPER_HANDS_BATCH_DELAY_MS);
          }
        }

        const paperHandsData: PaperHandsData = {
          totalMissedGains,
          tradesAnalysed,
          totalTradesRequested: winningTrades.length,
          topJeet,
          rateLimited
        };
        console.log("Paper hands result:", paperHandsData);
        console.log("Total missed gains:", paperHandsData?.totalMissedGains);
        console.log("Top jeet:", paperHandsData?.topJeet);
        const insight = buildPaperHandsInsight(paperHandsData);
        console.log("Insight built:", insight);
        setLoadingProgress(100);
        return insight;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return null;
        }

        console.error("PAPER HANDS ERROR:", error);
        return null;
      }
    };

    const fetchOnboardingData = async () => {
      try {
        setIsLoading(true);
        setLoadingProgress(5);
        setLoadingStage("Reading your trade history...");
        setSelectionMessage("");

        // Fire the baseline refresh in parallel with every other onboarding
        // fetch. It writes wallet_trades_historical + wallet_baselines and
        // can take 10–45s depending on cache warmth and wallet size. We do
        // not await it here — the loading UI keeps moving — and instead
        // wait on the resulting promise in saveTraderStyle, just before
        // navigating to the dashboard.
        baselineRefreshPromiseRef.current = (async () => {
          try {
            const baselineUrl = new URL(
              "/api/wallet/baseline/refresh",
              window.location.origin
            );
            baselineUrl.searchParams.set("wallet", walletAddress);
            const response = await fetch(baselineUrl, {
              method: "POST",
              signal: controller.signal
            });
            if (!response.ok) {
              const text = await response.text().catch(() => "");
              console.warn(
                `[onboarding] baseline refresh returned ${response.status}: ${text.slice(0, 200)}`
              );
              return;
            }
            console.log("[onboarding] baseline refresh complete");
          } catch (err) {
            if (err instanceof DOMException && err.name === "AbortError") {
              return;
            }
            console.warn("[onboarding] baseline refresh failed:", err);
          }
        })();

        const pnlUrl = new URL("/api/wallet/pnl", window.location.origin);
        const tokensUrl = new URL("/api/wallet/pnl/tokens", window.location.origin);
        pnlUrl.searchParams.set("address", walletAddress);
        pnlUrl.searchParams.set("period", "1m");
        tokensUrl.searchParams.set("address", walletAddress);
        tokensUrl.searchParams.set("period", "1m");

        const pnlRequest = fetch(pnlUrl, { signal: controller.signal });
        const tokensRequest = fetch(tokensUrl, { signal: controller.signal });

        const pnlResponse = await pnlRequest;
        const pnlData = await pnlResponse.json();

        if (!pnlResponse.ok) {
          throw new Error("Failed to fetch onboarding analysis data.");
        }

        setLoadingProgress(15);
        setLoadingStage("Analysing your patterns...");

        const tokensResponse = await tokensRequest;
        const tokensData = await tokensResponse.json();

        if (!tokensResponse.ok) {
          throw new Error("Failed to fetch onboarding analysis data.");
        }

        setLoadingProgress(50);
        setLoadingStage("Tracking your winners...");

        const totalStats = unwrapTotalStats(pnlData);
        const tokenData = unwrapTokenStats(tokensData);
        console.log(
          "Cielo token sample:",
          JSON.stringify(tokenData.slice(0, 5), null, 2)
        );
        console.log("Total tokens from Cielo:", tokenData.length);
        console.log(
          "PnL sample (first 10):",
          tokenData.slice(0, 10).map((token) => ({
            symbol: token.token_symbol,
            total_pnl_usd: token.total_pnl_usd,
            total_buy_usd: token.total_buy_usd,
            holding_time_seconds: token.holding_time_seconds,
            avg_buy_market_cap_usd: token.avg_buy_market_cap_usd
          }))
        );

        const debugWinners = tokenData.filter((token) => getPnlUsd(token) > 0);
        const debugLosers = tokenData.filter((token) => getPnlUsd(token) < 0);
        console.log("Winners count:", debugWinners.length);
        console.log("Losers count:", debugLosers.length);
        console.log(
          "Zero PnL count:",
          tokenData.filter((token) => getPnlUsd(token) === 0).length
        );

        const debugSmall = tokenData.filter(
          (token) => getTotalBuyUsd(token) < 100
        );
        const debugMedium = tokenData.filter((token) => {
          const totalBuyUsd = getTotalBuyUsd(token);
          return totalBuyUsd >= 100 && totalBuyUsd <= 500;
        });
        const debugLarge = tokenData.filter(
          (token) => getTotalBuyUsd(token) > 500
        );
        console.log("Small bucket size:", debugSmall.length);
        console.log("Medium bucket size:", debugMedium.length);
        console.log("Large bucket size:", debugLarge.length);

        console.log(
          "MC sample:",
          tokenData.slice(0, 10).map((token) => ({
            symbol: token.token_symbol,
            avg_buy_market_cap_usd: token.avg_buy_market_cap_usd
          }))
        );
        console.log(
          "Raw API response structure:",
          Object.keys(tokenData[0] || {})
        );

        const tokensTradedTotal =
          getNumber(totalStats.tokens_traded) ?? tokenData.length;

        if (tokensTradedTotal === 0) {
          setIsLoading(false);
          setSelectionMessage(
            "Looks like this wallet is new to trading. Your owl will start learning as you trade."
          );
          return;
        }

        if (tokenData.length === 0) {
          setIsLoading(false);
          setSelectionMessage(
            "We couldn't read your full history yet — connect again later for deeper insights."
          );
          return;
        }

        // Await paper hands before starting the card reveal
        const paperHandsInsight = await runPaperHandsAnalysis(
          tokenData,
          controller.signal
        );

        if (controller.signal.aborted) return;

        const baseInsights = buildInsights(totalStats, tokenData);
        let finalInsights = baseInsights;

        if (paperHandsInsight) {
          const whereEnterIndex = baseInsights.findIndex(
            (insight) => insight.label === "WHERE YOU ENTER"
          );

          if (whereEnterIndex !== -1) {
            finalInsights = [...baseInsights];
            finalInsights.splice(whereEnterIndex + 1, 0, paperHandsInsight);
          } else {
            finalInsights = [...baseInsights, paperHandsInsight];
          }
        } else {
          const whereEnterIndex = baseInsights.findIndex(
            (insight) => insight.label === "WHERE YOU ENTER"
          );
          const fallbackPaperHandsInsight = createInsight(
            "PAPER HANDS",
            "$0",
            "No early-exit upside detected yet",
            "Biggest miss will appear once Prowl finds one.",
            "#22c55e"
          );

          finalInsights = [...baseInsights];

          if (whereEnterIndex !== -1) {
            finalInsights.splice(whereEnterIndex + 1, 0, fallbackPaperHandsInsight);
          } else {
            finalInsights.push(fallbackPaperHandsInsight);
          }
        }

        setInsights(finalInsights);
        setIsLoading(false);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }

        console.error("ONBOARDING ANALYSIS ERROR:", error);
        setIsLoading(false);
        setSelectionMessage(
          "We couldn't read your full history yet — connect again later for deeper insights."
        );
      }
    };

    fetchOnboardingData();

    return () => controller.abort();
  }, [walletAddress]);

  const saveTraderStyle = async () => {
    if (!selectedStyle || !walletAddress) return;

    setIsSaving(true);

    try {
      const { error } = await supabase
        .from("users")
        .update({
          has_completed_onboarding: true,
          trader_style: selectedStyle
        })
        .eq("wallet_address", walletAddress);

      if (error) throw error;

      // Make sure the baseline computation kicked off at the start of
      // onboarding has finished before we navigate, so the dashboard has
      // wallet_baselines and wallet_trades_historical populated on first
      // paint. If the request rejected we log and proceed — the dashboard
      // can degrade gracefully and the nightly cron will retry.
      if (baselineRefreshPromiseRef.current) {
        try {
          await baselineRefreshPromiseRef.current;
        } catch (err) {
          console.warn("[onboarding] baseline refresh promise rejected:", err);
        }
      }

      router.push("/dashboard");
    } catch (error) {
      console.error("ONBOARDING SAVE ERROR:", error);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <main className="onboardingPage">
      {isLoading ? (
        <section className="onboardingLoadingScreen" aria-label="Loading analysis">
          <img
            alt="Prowl owl"
            className="onboardingOwl"
            height="80"
            src="/ProwlLogoTRANSPARENT.png"
            width="80"
          />
          <div style={{ textAlign: "center" }}>
            <p
              style={{
                color: "#131314",
                fontFamily: "Georgia, serif",
                fontSize: "26px",
                fontWeight: "500",
                letterSpacing: "-0.5px",
                marginBottom: "8px"
              }}
            >
              Loading
            </p>

            <p
              style={{
                color: "rgba(19,19,20,0.45)",
                fontSize: "13px",
                marginBottom: "32px"
              }}
            >
              {loadingStage}
            </p>

            <div
              style={{
                background: "rgba(19,19,20,0.08)",
                borderRadius: "100px",
                height: "3px",
                margin: "0 auto",
                overflow: "hidden",
                width: "280px"
              }}
            >
              <div
                style={{
                  background: "#131314",
                  borderRadius: "100px",
                  height: "100%",
                  transition: "width 600ms cubic-bezier(0.4, 0, 0.2, 1)",
                  width: `${loadingProgress}%`
                }}
              />
            </div>

            <p
              style={{
                color: "rgba(19,19,20,0.3)",
                fontSize: "11px",
                marginTop: "12px"
              }}
            >
              {loadingProgress}%
            </p>
          </div>
        </section>
      ) : (
        <section className="onboardingContent" aria-label="Prowl onboarding analysis">
          {selectionMessage ? (
            <p className="onboardingMessage">{selectionMessage}</p>
          ) : null}

          <h1 className="onboardingStatsTitle">Some of your stats this month</h1>

          {insights.length > 0 ? (
            <>
              <div className="onboardingStatsGrid">
                {insights.slice(0, 6).map((insight) => (
                  <article className="onboardingStatCard" key={insight.label}>
                    <div className="onboardingStatCardHeader">
                      <div
                        className="iconContainer"
                        style={{ background: insight.iconBgColor }}
                      >
                        <i
                          aria-hidden="true"
                          className={`ti ${insight.iconClass}`}
                          style={{ color: insight.iconColor }}
                        />
                      </div>
                      <span className="onboardingStatCardTitle">{insight.title}</span>
                      <i
                        aria-hidden="true"
                        className="ti ti-info-circle onboardingStatCardInfo"
                      />
                    </div>
                    <div
                      className="onboardingStatNumber"
                      style={
                        insight.statColor ? { color: insight.statColor } : undefined
                      }
                    >
                      {insight.statNumber}
                    </div>
                    <div className="onboardingStatDetail">{insight.detail}</div>
                    <div className="onboardingStatSubtext">{insight.sub}</div>
                  </article>
                ))}

                <div className="onboardingStatsLastRow">
                  {insights.slice(6, 8).map((insight) => (
                    <article className="onboardingStatCard" key={insight.label}>
                      <div className="onboardingStatCardHeader">
                        <div
                          className="iconContainer"
                          style={{ background: insight.iconBgColor }}
                        >
                          <i
                            aria-hidden="true"
                            className={`ti ${insight.iconClass}`}
                            style={{ color: insight.iconColor }}
                          />
                        </div>
                        <span className="onboardingStatCardTitle">{insight.title}</span>
                        <i
                          aria-hidden="true"
                          className="ti ti-info-circle onboardingStatCardInfo"
                        />
                      </div>
                      <div
                        className="onboardingStatNumber"
                        style={
                          insight.statColor ? { color: insight.statColor } : undefined
                        }
                      >
                        {insight.statNumber}
                      </div>
                      <div className="onboardingStatDetail">{insight.detail}</div>
                      <div className="onboardingStatSubtext">{insight.sub}</div>
                    </article>
                  ))}
                </div>
              </div>
            </>
          ) : null}

          <section className="traderSection" aria-label="Trader style">
            <h2 className="traderHeading">What kind of trader do you want to be?</h2>
            <p className="traderSub">This shapes how your owl coaches you.</p>

            <div className="traderCards">
              {TRADER_STYLES.map((style) => (
                <div
                  className={
                    selectedStyle === style.id
                      ? "traderCard selected"
                      : "traderCard"
                  }
                  key={style.id}
                  onClick={() => setSelectedStyle(style.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      setSelectedStyle(style.id);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                >
                  <img
                    alt={style.title}
                    className="traderImage"
                    src={`/coins/${style.id}.png`}
                  />
                  <h3 className="traderTitle">{style.title}</h3>
                  <p className="traderDesc">{style.description}</p>
                  <button className="selectBtn" type="button">
                    Select
                  </button>
                </div>
              ))}
            </div>

            {selectedStyle ? (
              <button
                className="enterProwlBtn"
                disabled={isSaving}
                onClick={saveTraderStyle}
                type="button"
              >
                {isSaving ? "Finalizing your profile..." : "Enter Prowl"}
              </button>
            ) : null}
          </section>
        </section>
      )}
    </main>
  );
}
