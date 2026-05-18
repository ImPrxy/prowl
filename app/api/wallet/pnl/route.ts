import { NextResponse } from "next/server";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const address = searchParams.get("address");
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

  cieloUrl.searchParams.set("timeframe", "30d");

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
