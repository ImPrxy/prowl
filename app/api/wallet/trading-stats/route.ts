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
  const period = searchParams.get("period") ?? "1m";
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
    )}/trading-stats`
  );

  cieloUrl.searchParams.set(
    "days",
    CIELO_TIMEFRAME_BY_PERIOD[period] ?? CIELO_TIMEFRAME_BY_PERIOD["1m"]
  );

  console.log("Calling Cielo trading-stats URL:", cieloUrl.toString());

  const response = await fetch(cieloUrl, {
    headers: {
      "X-API-KEY": cieloApiKey
    }
  });

  const stats = await response.json();

  if (!response.ok) {
    return NextResponse.json(stats, { status: response.status });
  }

  return NextResponse.json(stats);
}
