import { NextResponse } from "next/server";

const CIELO_TIMEFRAME_BY_PERIOD: Record<string, string> = {
  "1d": "1d",
  "1m": "30d",
  "1w": "7d",
  all: "max"
};

async function fetchAllTokens(
  walletAddress: string,
  apiKey: string,
  period: string
) {
  let allTokens: unknown[] = [];
  let nextObject: string | null = null;
  let hasNextPage = true;

  while (hasNextPage) {
    const cieloUrl = new URL(
      `https://feed-api.cielo.finance/api/v1/${encodeURIComponent(
        walletAddress
      )}/pnl/tokens`
    );
    cieloUrl.searchParams.set(
      "timeframe",
      CIELO_TIMEFRAME_BY_PERIOD[period] ?? CIELO_TIMEFRAME_BY_PERIOD.all
    );

    if (nextObject) {
      cieloUrl.searchParams.set("next_object", nextObject);
    }

    console.log(
      "Fetching with params:",
      Object.fromEntries(cieloUrl.searchParams)
    );

    const response = await fetch(cieloUrl, {
      headers: {
        "X-API-KEY": apiKey
      }
    });
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data?.error ?? "Failed to load wallet token PnL.");
    }

    if (Array.isArray(data?.data?.items)) {
      allTokens = [...allTokens, ...data.data.items];
    } else if (Array.isArray(data?.data)) {
      allTokens = [...allTokens, ...data.data];
    } else if (Array.isArray(data?.tokens)) {
      allTokens = [...allTokens, ...data.tokens];
    } else if (Array.isArray(data)) {
      allTokens = [...allTokens, ...data];
    }

    hasNextPage =
      data?.data?.paging?.has_next_page === true ||
      data?.paging?.has_next_page === true;
    nextObject =
      data?.data?.paging?.next_object || data?.paging?.next_object || null;

    if (allTokens.length >= 1000) {
      break;
    }
  }

  console.log(`Fetched ${allTokens.length} total tokens across all pages`);

  return allTokens;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const address = searchParams.get("address");
  const period = searchParams.get("period") ?? "all";
  const cieloApiKey = process.env.CIELO_API_KEY;

  if (!address) {
    return NextResponse.json(
      { error: "Missing required query parameter: address" },
      { status: 400 }
    );
  }

  if (!cieloApiKey) {
    return NextResponse.json(
      { error: "Missing CIELO_API_KEY environment variable" },
      { status: 500 }
    );
  }

  try {
    const allTokens = await fetchAllTokens(address, cieloApiKey, period);

    return NextResponse.json(allTokens);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to load wallet token PnL."
      },
      { status: 500 }
    );
  }
}
