import { NextResponse } from "next/server";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const address = searchParams.get("address");
  const timeframe = searchParams.get("timeframe");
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
    )}/pnl/tokens`
  );

  if (timeframe) {
    cieloUrl.searchParams.set("timeframe", timeframe);
  }

  const response = await fetch(cieloUrl, {
    headers: {
      "X-API-KEY": cieloApiKey
    }
  });
  const tokenPnl = await response.json();
  const tokenItems = Array.isArray(tokenPnl)
    ? tokenPnl
    : Array.isArray(tokenPnl?.data)
      ? tokenPnl.data
      : Array.isArray(tokenPnl?.tokens)
        ? tokenPnl.tokens
        : Array.isArray(tokenPnl?.data?.items)
          ? tokenPnl.data.items
          : [];

  console.log("CIELO TOKENS RAW:", tokenItems.slice(0, 3));

  if (!response.ok) {
    return NextResponse.json(tokenPnl, { status: response.status });
  }

  return NextResponse.json(tokenPnl);
}
