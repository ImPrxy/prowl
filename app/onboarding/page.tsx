"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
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
const PAPER_HANDS_BETWEEN_TOKEN_DELAY_MS = 2_000;
const PAPER_HANDS_BETWEEN_POOL_AND_OHLCV_DELAY_MS = 1_000;
const PAPER_HANDS_RETRY_DELAY_MS = 5_000;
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
      sub: `Your biggest early exit was ${data.topJeet.symbol} — you sold at ${formatMC(
        data.topJeet.sellMarketCap
      )} market cap, it ran to ${formatMC(data.topJeet.peakMarketCap)} after you left${partialNote}`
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
              ? "Exiting too fast costs you recoverable positions (based on single-entry trades)"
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
  const [loadingLineIndex, setLoadingLineIndex] = useState(0);
  const [insights, setInsights] = useState<Insight[]>([]);
  const [revealedCount, setRevealedCount] = useState(0);
  const [showTraderSelection, setShowTraderSelection] = useState(false);
  const [selectionMessage, setSelectionMessage] = useState("");
  const [selectedStyle, setSelectedStyle] = useState<TraderStyle>();
  const [isSaving, setIsSaving] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (!isLoading) {
      return;
    }

    const intervalId = window.setInterval(() => {
      setLoadingLineIndex((index) => (index + 1) % LOADING_LINES.length);
    }, LOADING_LINE_DURATION_MS);

    return () => window.clearInterval(intervalId);
  }, [isLoading]);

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
    ) => {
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
          return;
        }

        const apiKey = process.env.NEXT_PUBLIC_COINGECKO_API_KEY;

        if (!apiKey) {
          return;
        }

        let totalMissedGains = 0;
        let tradesAnalysed = 0;
        let rateLimited = false;
        let topJeet: PaperHandsData["topJeet"] = null;

        for (let index = 0; index < winningTrades.length; index += 1) {
          const trade = winningTrades[index];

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
            rateLimited = true;
            break;
          }

          if (!poolResponse.ok) {
            continue;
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
            continue;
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
            rateLimited = true;
            break;
          }

          if (!ohlcvResponse.ok) {
            continue;
          }

          const ohlcvData = await ohlcvResponse.json();
          console.log(
            `${trade.token_symbol} raw OHLCV keys:`,
            Object.keys(ohlcvData?.data?.attributes || {})
          );
          const candles = ohlcvData?.data?.attributes?.ohlcv_list || [];
          const peakPrice = getPeakPrice(
            candles
          );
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

          tradesAnalysed += 1;

          if (peakPrice === null || peakPrice <= trade.average_sell_price) {
            continue;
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
            continue;
          }

          totalMissedGains += missedGains;

          if (!topJeet || missedGains > topJeet.missedGains) {
            topJeet = {
              symbol: trade.token_symbol || "Unknown",
              missedGains,
              sellMarketCap: trade.avg_sell_market_cap_usd,
              peakMarketCap
            };
          }

          if (index < winningTrades.length - 1 && !rateLimited) {
            await delay(PAPER_HANDS_BETWEEN_TOKEN_DELAY_MS);
          }
        }

        const paperHandsData: PaperHandsData = {
          totalMissedGains,
          tradesAnalysed,
          totalTradesRequested: winningTrades.length,
          topJeet,
          rateLimited
        };
        const insight = buildPaperHandsInsight(paperHandsData);
        console.log("Paper hands result:", paperHandsData);
        console.log("Total missed gains:", paperHandsData?.totalMissedGains);
        console.log("Top jeet:", paperHandsData?.topJeet);
        console.log("Insight built:", buildPaperHandsInsight(paperHandsData));

        if (!insight) {
          return;
        }

        setInsights((prev) => {
          if (prev.some((entry) => entry.label === "PAPER HANDS")) {
            return prev;
          }

          const whereEnterIndex = prev.findIndex(
            (item) => item.label === "WHERE YOU ENTER"
          );

          if (whereEnterIndex === -1) {
            return [...prev, insight];
          }

          const newInsights = [...prev];
          newInsights.splice(whereEnterIndex + 1, 0, insight);
          return newInsights;
        });
        console.log("setInsights called with paper hands insight");
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }

        console.error("PAPER HANDS ERROR:", error);
      }
    };

    const fetchOnboardingData = async () => {
      try {
        setIsLoading(true);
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

        const debugWinners = tokenData.filter(
          (token) => getPnlUsd(token) > 0
        );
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

        setIsLoading(false);

        if (tokensTradedTotal === 0) {
          setSelectionMessage(
            "Looks like this wallet is new to trading. Your owl will start learning as you trade."
          );
          setShowTraderSelection(true);
          return;
        }

        if (tokenData.length === 0) {
          setSelectionMessage(
            "We couldn't read your full history yet — connect again later for deeper insights."
          );
          setShowTraderSelection(true);
          return;
        }

        setInsights(buildInsights(totalStats, tokenData));
        setRevealedCount(0);

        void runPaperHandsAnalysis(tokenData, controller.signal);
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

  useEffect(() => {
    if (isLoading || insights.length === 0) {
      return;
    }

    if (insights.length > revealedCount) {
      const timerId = window.setTimeout(
        () => setRevealedCount((count) => count + 1),
        revealedCount === 0 ? 0 : 500
      );

      return () => window.clearTimeout(timerId);
    }
  }, [insights.length, isLoading, revealedCount]);

  useEffect(() => {
    if (
      isLoading ||
      insights.length === 0 ||
      revealedCount < insights.length ||
      showTraderSelection
    ) {
      return;
    }

    const timerId = window.setTimeout(
      () => setShowTraderSelection(true),
      TRADER_STYLE_REVEAL_DELAY_MS
    );

    return () => window.clearTimeout(timerId);
  }, [insights.length, isLoading, revealedCount, showTraderSelection]);

  const saveTraderStyle = async () => {
    if (!selectedStyle || !walletAddress) {
      return;
    }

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

      if (error) {
        throw error;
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
      <section className="onboardingPanel" aria-label="Prowl onboarding analysis">
        <img
          alt="Prowl owl"
          className="onboardingOwl"
          height="80"
          src="/ProwlLogoTRANSPARENT.png"
          width="80"
        />

        {isLoading ? (
          <p className="onboardingLoadingText" key={loadingLineIndex}>
            {LOADING_LINES[loadingLineIndex]}
          </p>
        ) : null}

        {!isLoading && selectionMessage ? (
          <p className="onboardingMessage">{selectionMessage}</p>
        ) : null}

        {!isLoading && insights.length > 0 ? (
          <div className="onboardingInsights">
            {insights
              .filter((_, index) => index < revealedCount)
              .map((insight) => (
              <article className="onboardingInsight" key={insight.label}>
                <p className="onboardingInsightLabel">{insight.label}</p>
                <h2>{insight.main}</h2>
                <p>{insight.sub}</p>
              </article>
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
      </section>
    </main>
  );
}
