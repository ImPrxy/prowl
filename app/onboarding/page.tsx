"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { useRouter } from "next/navigation";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { createSupabaseClient } from "../supabase-client";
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
  label: string;
  main: string;
  sub: string;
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

const LOADING_LINES = [
  "Reading your last 30 days...",
  "Analysing your full trade history...",
  "Tracking where your winners went after you sold...",
  "Identifying your patterns...",
  "Almost ready..."
];
const LOADING_LINE_DURATION_MS = 1_800;
const INSIGHT_REVEAL_DELAY_MS = 2_000;
const TRADER_STYLE_REVEAL_DELAY_MS = 2_000;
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

function formatMinutes(seconds: number | null) {
  return seconds === null ? "—" : `${(seconds / 60).toFixed(1)}m`;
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
    return {
      label: "PAPER HANDS",
      main: `You left an estimated ${formatDollars(missed)} on the table this month`,
      sub: `Biggest miss: ${data.topJeet.symbol} · ${formatMC(
        data.topJeet.sellMarketCap
      )} → ${formatMC(data.topJeet.peakMarketCap)}${partialNote}`
    };
  }

  return {
    label: "PAPER HANDS",
    main: "You captured most of the upside on your winners this month",
    sub: `Estimated ${formatDollars(missed)} left on the table — relatively disciplined exits${partialNote}`
  };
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

function highlightFirstMatch(
  text: string,
  pattern: RegExp,
  style: CSSProperties
): ReactNode {
  const match = text.match(pattern);

  if (!match || match.index === undefined) {
    return text;
  }

  const value = match[0];

  return (
    <>
      {text.slice(0, match.index)}
      <span style={style}>{value}</span>
      {text.slice(match.index + value.length)}
    </>
  );
}

function getInsightTitle(label: string) {
  const titles: Record<string, string> = {
    "HOW YOU HOLD": "Hold Rate",
    "PANIC SELLING": "Panic Sells",
    "PAPER HANDS": "Paper Hands",
    "REVENGE TRADING": "Revenge Trades",
    "WHERE YOU ENTER": "Avg Entry",
    "WHERE YOU PERFORM": "Performance",
    "YOUR EXTREMES": "Extremes",
    "YOUR WIN RATE": "Winrate"
  };

  return titles[label] ?? label;
}

function getInsightIconClass(label: string) {
  const icons: Record<string, string> = {
    "HOW YOU HOLD": "ti-clock",
    "PANIC SELLING": "ti-run",
    "PAPER HANDS": "ti-hand-stop",
    "REVENGE TRADING": "ti-flame",
    "WHERE YOU ENTER": "ti-crosshair",
    "WHERE YOU PERFORM": "ti-chart-bar",
    "YOUR EXTREMES": "ti-arrows-diff",
    "YOUR WIN RATE": "ti-trophy"
  };

  return icons[label] ?? "ti-circle";
}

function getInsightAccentClass(label: string) {
  if (
    label === "PAPER HANDS" ||
    label === "PANIC SELLING" ||
    label === "REVENGE TRADING"
  ) {
    return "warning";
  }

  if (label === "YOUR EXTREMES") {
    return "positive";
  }

  return "neutral";
}

function renderInsightMain(insight: Insight): ReactNode {
  if (insight.label === "PAPER HANDS") {
    return highlightFirstMatch(insight.main, /\$[\d,.]+[kKmM]?/, {
      color: "#22c55e"
    });
  }

  if (insight.label === "YOUR WIN RATE") {
    const winCount = insight.main.match(/(?<=You win )\d+(?= in every 10 trades)/)?.[0];

    if (!winCount) {
      return insight.main;
    }

    return (
      <>
        <span
          style={{
            color: "#131314",
            fontFamily: "Georgia, serif",
            fontSize: 28,
            fontWeight: 400
          }}
        >
          {winCount}
        </span>
        /10 trades profitable
      </>
    );
  }

  if (insight.label === "PANIC SELLING") {
    const percentage = insight.main.match(/[\d.]+%/);
    const value = percentage ? Number.parseFloat(percentage[0]) : null;

    if (value === null || Number.isNaN(value)) {
      return insight.main;
    }

    const color = value > 30 ? "#ef4444" : value < 20 ? "#22c55e" : undefined;
    return color
      ? highlightFirstMatch(insight.main, /[\d.]+%/, { color })
      : insight.main;
  }

  if (insight.label === "REVENGE TRADING") {
    const percentage = insight.main.match(/[\d.]+%/);
    const value = percentage ? Number.parseFloat(percentage[0]) : null;

    if (value === null || Number.isNaN(value) || value <= 25) {
      return insight.main;
    }

    return highlightFirstMatch(insight.main, /[\d.]+%/, { color: "#ef4444" });
  }

  if (insight.label === "YOUR EXTREMES") {
    const [, bestTrade, worstTrade] =
      insight.main.match(/^Best trade: (.+?) · Worst trade: (.+)$/) ?? [];

    if (!bestTrade || !worstTrade) {
      return insight.main;
    }

    return (
      <>
        <span style={{ display: "block" }}>
          Best trade: <span style={{ color: "#22c55e" }}>{bestTrade}</span>
        </span>
        <span style={{ display: "block" }}>
          Worst trade:{" "}
          {worstTrade.startsWith("-") ? (
            <span style={{ color: "#ef4444" }}>{worstTrade}</span>
          ) : (
            worstTrade
          )}
        </span>
      </>
    );
  }

  return insight.main;
}

function buildInsights(totalStats: TotalStats, tokenData: TokenStats[]) {
  const tokensTradedTotal = getNumber(totalStats.tokens_traded) ?? tokenData.length;
  const hasEnoughData = (minimum: number) => tokensTradedTotal >= minimum;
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
  const winsPerTen = Math.round(perTokenWinRate / 10);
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
  const entryInsight =
    medianEntryMarketCap === null
      ? {
          label: "WHERE YOU ENTER",
          main: "Not enough data yet",
          sub: "Prowl needs market cap data before it can judge your entries."
        }
      : medianEntryMarketCap < 50_000
        ? {
            label: "WHERE YOU ENTER",
            main: `You hunt early — average entry at ${formatMarketCap(
              medianEntryMarketCap
            )} market cap`,
            sub: "High risk, high reward. You like finding things before they move."
          }
        : medianEntryMarketCap <= 500_000
          ? {
              label: "WHERE YOU ENTER",
              main: `You enter at mid-cap — average ${formatMarketCap(
                medianEntryMarketCap
              )} market cap`,
              sub: "Balanced risk. You wait for some confirmation before entering."
            }
          : {
              label: "WHERE YOU ENTER",
              main: `You buy late — average entry at ${formatMarketCap(
                medianEntryMarketCap
              )} market cap`,
              sub: "You prefer safety over upside. Earlier entries could improve your ROI."
            };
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

  return [
    {
      label: "YOUR WIN RATE",
      main: `You win ${winsPerTen} in every 10 trades`,
      sub: `Across ${tokenData.length.toLocaleString(
        "en"
      )} tokens in the last 30 days${
        tokenData.length < 20
          ? " — early data, patterns will sharpen over time"
          : ""
      }`
    },
    hasEnoughData(10)
      ? {
          label: "HOW YOU HOLD",
          main:
            losers.length === 0
              ? `You hold your winners for ${formatMinutes(avgWinnerHoldTime)}`
              : `You hold winners for ${formatMinutes(
                  avgWinnerHoldTime
                )} and cut losers at ${formatMinutes(avgLoserHoldTime)}`,
          sub:
            losers.length === 0
              ? "No losing trades to compare against yet — come back as your history grows"
              : avgWinnerHoldTime !== null &&
                  avgLoserHoldTime !== null &&
                  avgWinnerHoldTime < avgLoserHoldTime
              ? "You're cutting winners early and holding losers too long"
              : "You're letting winners run — that's disciplined"
        }
      : null,
    hasEnoughData(15) && bestBucket
      ? {
          label: "WHERE YOU PERFORM",
          main: `Your win rate is highest on ${bestBucket.label} positions`,
          sub: worstBucket
            ? `${bestBucket.stats.winRate}% win rate on ${bestBucket.label} entries vs ${worstBucket.stats.winRate}% on ${worstBucket.label} ones`
            : `${bestBucket.stats.winRate}% win rate when you size ${bestBucket.range}`
        }
      : null,
    entryInsight,
    hasEnoughData(10) && losingPnlValues.length > 0
      ? {
          label: "PANIC SELLING",
          main:
            panicSellRate > 20
              ? `${panicSellRate.toFixed(
                  1
                )}% of your losses are closed in under 60 seconds`
              : `You rarely panic sell — only ${panicSellRate.toFixed(
                  1
                )}% of losses`,
          sub:
            panicSellRate > 20
              ? "(based on single-entry trades only)"
              : "Good. Patience is an edge. (based on single-entry trades)"
        }
      : null,
    hasEnoughData(15) && eligibleSequences >= 5
      ? {
          label: "REVENGE TRADING",
          main: hasRevengeTradingTendency
            ? `You sized up significantly after losses ${revengeRate}% of the time`
            : "Your position sizing stays controlled after losses",
          sub: `${revengeCount} times out of ${eligibleSequences} losses, your next trade was 50%+ larger`
        }
      : null,
    {
      label: "YOUR EXTREMES",
      main: `Best trade: +$${formatCurrencyAmount(
        Math.max(0, biggestWin)
      )} · Worst trade: ${
        biggestLoss === null
          ? "No losses on record"
          : `-$${formatCurrencyAmount(biggestLoss)}`
      }`,
      sub: "This is your range. The goal is to make the left number happen more."
    }
  ].filter((insight): insight is Insight => Boolean(insight));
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
  const [loadingLineIndex, setLoadingLineIndex] = useState(0);
  const [loadingMessage, setLoadingMessage] = useState(LOADING_LINES[0]);
  const [insights, setInsights] = useState<Insight[]>([]);
  const [selectionMessage, setSelectionMessage] = useState("");

  // Card reveal animation state
  const [activeCardIndex, setActiveCardIndex] = useState<number | null>(null);
  const [flyingStyle, setFlyingStyle] = useState<CSSProperties>({});
  const [landedIndices, setLandedIndices] = useState<number[]>([]);
  const [pulseSet, setPulseSet] = useState<Set<number>>(new Set());
  const [showTraderSelection, setShowTraderSelection] = useState(false);

  const [selectedStyle, setSelectedStyle] = useState<TraderStyle>();
  const [isSaving, setIsSaving] = useState(false);

  const gridCellRefs = useRef<(HTMLDivElement | null)[]>([]);
  const isCancelledRef = useRef(false);

  // Cycle loading messages while fetching
  useEffect(() => {
    if (!isLoading) return;

    const id = window.setInterval(
      () => {
        setLoadingLineIndex((i) => {
          const nextIndex = (i + 1) % LOADING_LINES.length;
          setLoadingMessage((message) =>
            LOADING_LINES.includes(message) ? LOADING_LINES[nextIndex] : message
          );
          return nextIndex;
        });
      },
      LOADING_LINE_DURATION_MS
    );

    return () => window.clearInterval(id);
  }, [isLoading]);

  // Data fetch — awaits ALL data (Cielo + paper hands) before setting insights
  useEffect(() => {
    if (!walletAddress) {
      setSelectionMessage(
        "We couldn't read your full history yet — connect again later for deeper insights."
      );
      setShowTraderSelection(true);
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
          return null;
        }

        const apiKey = process.env.NEXT_PUBLIC_COINGECKO_API_KEY;

        if (!apiKey) {
          return null;
        }

        setLoadingMessage(`Analysing ${winningTrades.length} winning trades...`);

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
          Promise.all(trades.map((trade) => processOneTrade(trade)));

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

          const processedCount = Math.min(
            index + batch.length,
            winningTrades.length
          );
          setLoadingMessage(`Trade ${processedCount} of ${winningTrades.length}...`);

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
        setLoadingLineIndex(0);
        setLoadingMessage("Reading your last 30 days...");
        setShowTraderSelection(false);
        setSelectionMessage("");

        const pnlUrl = new URL("/api/wallet/pnl", window.location.origin);
        const tokensUrl = new URL("/api/wallet/pnl/tokens", window.location.origin);
        pnlUrl.searchParams.set("address", walletAddress);
        pnlUrl.searchParams.set("period", "1m");
        tokensUrl.searchParams.set("address", walletAddress);
        tokensUrl.searchParams.set("period", "1m");

        const [pnlResponse, tokensResponse] = await Promise.all([
          fetch(pnlUrl, { signal: controller.signal }),
          fetch(tokensUrl, { signal: controller.signal })
        ]);
        const [pnlData, tokensData] = await Promise.all([
          pnlResponse.json(),
          tokensResponse.json()
        ]);

        if (!pnlResponse.ok || !tokensResponse.ok) {
          throw new Error("Failed to fetch onboarding analysis data.");
        }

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
          setShowTraderSelection(true);
          return;
        }

        if (tokenData.length === 0) {
          setIsLoading(false);
          setSelectionMessage(
            "We couldn't read your full history yet — connect again later for deeper insights."
          );
          setShowTraderSelection(true);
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
        setShowTraderSelection(true);
      }
    };

    fetchOnboardingData();

    return () => controller.abort();
  }, [walletAddress]);

  // Sequential card reveal — runs once when all data is ready
  useEffect(() => {
    if (isLoading || insights.length === 0) return;

    isCancelledRef.current = false;

    const runReveal = async () => {
      const alreadyLanded: number[] = [];

      for (let i = 0; i < insights.length; i++) {
        if (isCancelledRef.current) return;

        // Place card at viewport center, start invisible
        setActiveCardIndex(i);
        setFlyingStyle({
          opacity: 0,
          transform: "translate(-50%, -50%) scale(1.71)",
          transition: "none"
        });

        // One frame then animate in
        await delay(16);
        if (isCancelledRef.current) return;

        setFlyingStyle({
          opacity: 1,
          transform: "translate(-50%, -50%) scale(1.8)",
          transition: "opacity 400ms ease, transform 400ms ease"
        });

        // Hold on center stage (enter animation + hold)
        await delay(400 + 2000);
        if (isCancelledRef.current) return;

        // Compute delta from viewport center to grid cell center
        const cell = gridCellRefs.current[i];
        let dx = 0;
        let dy = 0;

        if (cell) {
          const r = cell.getBoundingClientRect();
          dx = r.left + r.width / 2 - window.innerWidth / 2;
          dy = r.top + r.height / 2 - window.innerHeight / 2;
        }

        // Fly to grid position
        setFlyingStyle({
          opacity: 0,
          transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1)`,
          transition:
            "opacity 600ms cubic-bezier(0.4, 0, 0.2, 1), transform 600ms cubic-bezier(0.4, 0, 0.2, 1)"
        });

        await delay(600);
        if (isCancelledRef.current) return;

        // Land: reveal the grid cell, pulse previously landed cards
        if (alreadyLanded.length > 0) {
          setPulseSet(new Set(alreadyLanded));
        }

        setLandedIndices((prev) => [...prev, i]);
        setActiveCardIndex(null);
        alreadyLanded.push(i);

        // Clear pulse after it plays
        await delay(300);
        if (isCancelledRef.current) return;
        setPulseSet(new Set());

        // Brief pause before next card enters
        await delay(300);
        if (isCancelledRef.current) return;
      }

      // All cards landed — show trader style selection
      await delay(800);

      if (!isCancelledRef.current) {
        setShowTraderSelection(true);
      }
    };

    runReveal();

    return () => {
      isCancelledRef.current = true;
    };
  }, [isLoading, insights]);

  const saveTraderStyle = async () => {
    if (!selectedStyle || !walletAddress) return;

    setIsSaving(true);

    try {
      const supabase = createSupabaseClient();
      const { error } = await supabase
        .from("users")
        .update({
          has_completed_onboarding: true,
          trader_style: selectedStyle
        })
        .eq("wallet_address", walletAddress);

      if (error) throw error;

      router.push("/dashboard");
    } catch (error) {
      console.error("ONBOARDING SAVE ERROR:", error);
    } finally {
      setIsSaving(false);
    }
  };

  const activeInsight =
    activeCardIndex !== null ? (insights[activeCardIndex] ?? null) : null;

  return (
    <main className="onboardingPage">
      <div className="onboardingPanel">
        <img
          alt="Prowl owl"
          className="onboardingOwl"
          height="80"
          src="/ProwlLogoTRANSPARENT.png"
          width="80"
        />

        {isLoading ? (
          <p className="onboardingLoadingText" key={loadingMessage}>
            {loadingMessage}
          </p>
        ) : null}

        {!isLoading && selectionMessage ? (
          <p className="onboardingMessage">{selectionMessage}</p>
        ) : null}

        {/* Insight grid — always rendered once data is ready, cells fade in as cards land */}
        {!isLoading && insights.length > 0 ? (
          <div
            className="onboardingGrid"
            style={{
              opacity: showTraderSelection ? 0.35 : 1,
              transition: "opacity 800ms ease"
            }}
          >
            {insights.map((insight, i) => (
              <div
                className={[
                  "onboardingGridCell",
                  getInsightAccentClass(insight.label),
                  landedIndices.includes(i) ? "landed" : "",
                  pulseSet.has(i) ? "pulsing" : ""
                ]
                  .filter(Boolean)
                  .join(" ")}
                key={insight.label}
                ref={(el) => {
                  gridCellRefs.current[i] = el;
                }}
              >
                <div
                  style={{
                    alignItems: "flex-start",
                    display: "flex",
                    justifyContent: "space-between",
                    marginBottom: "12px"
                  }}
                >
                  <span
                    style={{
                      color: "#131314",
                      fontFamily: "Georgia, serif",
                      fontSize: "32px",
                      lineHeight: 1.1
                    }}
                  >
                    {getInsightTitle(insight.label)}
                  </span>
                  <i
                    aria-hidden="true"
                    className={`ti ${getInsightIconClass(insight.label)} onboardingCardIcon`}
                    style={{
                      color: "rgba(19,19,20,0.2)",
                      flexShrink: 0,
                      fontSize: "20px",
                      marginLeft: "8px",
                      marginTop: "6px"
                    }}
                  />
                </div>
                <div
                  style={{
                    borderTop: "0.5px solid rgba(19,19,20,0.08)",
                    marginBottom: "8px",
                    paddingTop: "10px"
                  }}
                />
                <p className="onboardingCardMain">{renderInsightMain(insight)}</p>
                <p className="onboardingCardSub">{insight.sub}</p>
              </div>
            ))}
          </div>
        ) : null}

        {showTraderSelection ? (
          <section className="traderStyleSection" aria-label="Trader style">
            <h1>What kind of trader do you want to be?</h1>
            <p>This shapes how your owl coaches you.</p>

            <div className="traderStyleGrid">
              {TRADER_STYLES.map((style) => (
                <button
                  className={
                    selectedStyle === style.id
                      ? "traderStyleCard selected"
                      : "traderStyleCard"
                  }
                  key={style.id}
                  onClick={() => setSelectedStyle(style.id)}
                  type="button"
                >
                  <span>{style.title}</span>
                  <small>{style.description}</small>
                </button>
              ))}
            </div>

            {selectedStyle ? (
              <button
                className="onboardingEnterButton"
                disabled={isSaving}
                onClick={saveTraderStyle}
                type="button"
              >
                Enter Prowl
              </button>
            ) : null}
          </section>
        ) : null}
      </div>

      {/* Flying card — position: fixed, center stage during reveal */}
      {activeInsight !== null ? (
        <div
          className={`onboardingFlyingCard ${getInsightAccentClass(
            activeInsight.label
          )}`}
          style={flyingStyle}
        >
          <div
            style={{
              alignItems: "flex-start",
              display: "flex",
              justifyContent: "space-between",
              marginBottom: "12px"
            }}
          >
            <span
              style={{
                color: "#131314",
                fontFamily: "Georgia, serif",
                fontSize: "32px",
                lineHeight: 1.1
              }}
            >
              {getInsightTitle(activeInsight.label)}
            </span>
            <i
              aria-hidden="true"
              className={`ti ${getInsightIconClass(
                activeInsight.label
              )} onboardingCardIcon`}
              style={{
                color: "rgba(19,19,20,0.2)",
                flexShrink: 0,
                fontSize: "20px",
                marginLeft: "8px",
                marginTop: "6px"
              }}
            />
          </div>
          <div
            style={{
              borderTop: "0.5px solid rgba(19,19,20,0.08)",
              marginBottom: "8px",
              paddingTop: "10px"
            }}
          />
          <p className="onboardingCardMain">{renderInsightMain(activeInsight)}</p>
          <p className="onboardingCardSub">{activeInsight.sub}</p>
        </div>
      ) : null}
    </main>
  );
}
