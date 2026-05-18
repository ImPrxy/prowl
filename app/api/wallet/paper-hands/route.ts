import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const GECKO_BASE = "https://api.geckoterminal.com/api/v2/networks/solana";
const BETWEEN_TOKEN_DELAY_MS = 2_000;
const BETWEEN_POOL_AND_OHLCV_DELAY_MS = 1_000;
const RETRY_DELAY_MS = 5_000;
const MAX_TRADES_TO_ANALYSE = 15;

type PaperHandsTradeInput = {
  token_address?: unknown;
  token_symbol?: unknown;
  average_sell_price?: unknown;
  avg_sell_market_cap_usd?: unknown;
  total_sell_amount?: unknown;
  last_trade?: unknown;
  total_pnl_usd?: unknown;
};

type TopJeet = {
  symbol: string;
  missedGains: number;
  sellMarketCap: number;
  peakMarketCap: number;
};

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url: string, options: RequestInit) {
  const response = await fetch(url, options);

  if (response.status === 429) {
    await delay(RETRY_DELAY_MS);
    return fetch(url, options);
  }

  return response;
}

function buildHeaders() {
  const headers: Record<string, string> = { Accept: "application/json" };
  const apiKey = process.env.COINGECKO_API_KEY;

  if (apiKey) {
    headers["x-cg-pro-api-key"] = apiKey;
  }

  return headers;
}

function toNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function normalizeTrade(input: PaperHandsTradeInput) {
  const tokenAddress =
    typeof input?.token_address === "string" ? input.token_address.trim() : "";
  const tokenSymbol =
    typeof input?.token_symbol === "string" && input.token_symbol.trim()
      ? input.token_symbol.trim()
      : "Unknown";
  const averageSellPrice = toNumber(input?.average_sell_price);
  const avgSellMarketCapUsd = toNumber(input?.avg_sell_market_cap_usd);
  const totalSellAmount = toNumber(input?.total_sell_amount);
  const lastTrade = toNumber(input?.last_trade);
  const totalPnlUsd = toNumber(input?.total_pnl_usd) ?? 0;

  if (
    !tokenAddress ||
    averageSellPrice === null ||
    averageSellPrice <= 0 ||
    avgSellMarketCapUsd === null ||
    avgSellMarketCapUsd <= 0 ||
    totalSellAmount === null ||
    totalSellAmount <= 0 ||
    lastTrade === null ||
    lastTrade <= 0
  ) {
    return null;
  }

  return {
    tokenAddress,
    tokenSymbol,
    averageSellPrice,
    avgSellMarketCapUsd,
    totalSellAmount,
    lastTrade,
    totalPnlUsd
  };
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

    const high = toNumber(candle[2]);

    if (high !== null && high > peak) {
      peak = high;
    }
  }

  return peak > 0 ? peak : null;
}

export async function POST(request: Request) {
  let parsedBody: { trades?: PaperHandsTradeInput[] };

  console.log("CoinGecko API key present:", !!process.env.COINGECKO_API_KEY);
  console.log(
    "API key first 8 chars:",
    process.env.COINGECKO_API_KEY?.slice(0, 8)
  );

  try {
    parsedBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body." },
      { status: 400 }
    );
  }

  const rawTrades = Array.isArray(parsedBody.trades) ? parsedBody.trades : [];
  const normalizedTrades = rawTrades
    .map(normalizeTrade)
    .filter((trade): trade is NonNullable<ReturnType<typeof normalizeTrade>> =>
      Boolean(trade)
    )
    .sort((a, b) => b.totalPnlUsd - a.totalPnlUsd)
    .slice(0, MAX_TRADES_TO_ANALYSE);

  if (normalizedTrades.length === 0) {
    return NextResponse.json({
      totalMissedGains: 0,
      tradesAnalysed: 0,
      totalTradesRequested: rawTrades.length,
      topJeet: null,
      rateLimited: false
    });
  }

  const headers = buildHeaders();

  let totalMissedGains = 0;
  let tradesAnalysed = 0;
  let rateLimited = false;
  let topJeet: TopJeet | null = null;

  for (let index = 0; index < normalizedTrades.length; index += 1) {
    const trade = normalizedTrades[index];

    try {
      const poolResponse = await fetchWithRetry(
        `${GECKO_BASE}/tokens/${encodeURIComponent(trade.tokenAddress)}/pools?page=1`,
        { headers, cache: "no-store" }
      );
      console.log(`Token ${trade.tokenSymbol}: pool call ${poolResponse.status}`);

      if (poolResponse.status === 429) {
        console.warn(
          "PAPER HANDS RATE LIMITED while fetching pools — returning partial results"
        );
        rateLimited = true;
        break;
      }

      if (!poolResponse.ok) {
        continue;
      }

      const poolData = await poolResponse.json();
      const poolAddress =
        typeof poolData?.data?.[0]?.attributes?.address === "string"
          ? poolData.data[0].attributes.address
          : null;

      if (!poolAddress) {
        continue;
      }

      await delay(BETWEEN_POOL_AND_OHLCV_DELAY_MS);

      const ohlcvResponse = await fetchWithRetry(
        `${GECKO_BASE}/pools/${encodeURIComponent(poolAddress)}/ohlcv/hour?after_timestamp=${trade.lastTrade}&limit=1000`,
        { headers, cache: "no-store" }
      );
      console.log(
        `Token ${trade.tokenSymbol}: pool call ${poolResponse.status}, ohlcv call ${ohlcvResponse.status}`
      );

      if (ohlcvResponse.status === 429) {
        console.warn(
          "PAPER HANDS RATE LIMITED while fetching OHLCV — returning partial results"
        );
        rateLimited = true;
        break;
      }

      if (!ohlcvResponse.ok) {
        continue;
      }

      const ohlcvData = await ohlcvResponse.json();
      const peakPrice = getPeakPrice(ohlcvData?.data?.attributes?.ohlcv_list);

      tradesAnalysed += 1;

      if (peakPrice === null || peakPrice <= trade.averageSellPrice) {
        continue;
      }

      const missedGains =
        (peakPrice - trade.averageSellPrice) * trade.totalSellAmount;
      const priceRatio = peakPrice / trade.averageSellPrice;
      const estimatedPeakMarketCap = trade.avgSellMarketCapUsd * priceRatio;

      if (
        !Number.isFinite(missedGains) ||
        missedGains <= 0 ||
        !Number.isFinite(estimatedPeakMarketCap) ||
        estimatedPeakMarketCap <= 0
      ) {
        continue;
      }

      totalMissedGains += missedGains;

      if (!topJeet || missedGains > topJeet.missedGains) {
        topJeet = {
          symbol: trade.tokenSymbol,
          missedGains,
          sellMarketCap: trade.avgSellMarketCapUsd,
          peakMarketCap: estimatedPeakMarketCap
        };
      }
    } catch (error) {
      console.error("PAPER HANDS TRADE ERROR:", error);
    }

    if (index < normalizedTrades.length - 1 && !rateLimited) {
      await delay(BETWEEN_TOKEN_DELAY_MS);
    }
  }

  return NextResponse.json({
    totalMissedGains,
    tradesAnalysed,
    totalTradesRequested: normalizedTrades.length,
    topJeet,
    rateLimited
  });
}
