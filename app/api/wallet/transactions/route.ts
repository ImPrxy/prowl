import { NextResponse } from "next/server";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const address = searchParams.get("address");
  const heliusApiKey = process.env.HELIUS_API_KEY;

  if (!address) {
    return NextResponse.json(
      { error: "Missing required query parameter: address" },
      { status: 400 }
    );
  }

  if (!heliusApiKey) {
    return NextResponse.json(
      { error: "Missing HELIUS_API_KEY environment variable" },
      { status: 500 }
    );
  }

  const heliusUrl = new URL(
    `https://api.helius.xyz/v0/addresses/${encodeURIComponent(
      address
    )}/transactions`
  );
  heliusUrl.searchParams.set("api-key", heliusApiKey);
  heliusUrl.searchParams.set("limit", "100");

  const response = await fetch(heliusUrl);
  const transactions = await response.json();

  if (!response.ok) {
    return NextResponse.json(transactions, { status: response.status });
  }

  return NextResponse.json(transactions);
}
