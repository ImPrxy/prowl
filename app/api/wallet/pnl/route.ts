import { NextResponse } from "next/server";

const CIELO_TIMEFRAME_BY_PERIOD: Record<string, string> = {
  "1d": "1d",
  "1m": "30d",
  "1w": "7d",
  all: "max"
};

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

  const cieloUrl = new URL(
    `https://feed-api.cielo.finance/api/v1/${encodeURIComponent(
      address
    )}/pnl/total-stats`
  );

  cieloUrl.searchParams.set(
    "timeframe",
    CIELO_TIMEFRAME_BY_PERIOD[period] ?? CIELO_TIMEFRAME_BY_PERIOD.all
  );

  console.log("Calling Cielo PnL URL:", cieloUrl.toString());
  console.log("Fetching with params:", Object.fromEntries(cieloUrl.searchParams));

  const response = await fetch(cieloUrl, {
    headers: {
      "X-API-KEY": cieloApiKey
    }
  });
  const pnl = await response.json();

  console.log("Cielo PnL response:", pnl);

  if (!response.ok) {
    return NextResponse.json(pnl, { status: response.status });
  }

  return NextResponse.json(pnl);
}
