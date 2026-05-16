import { NextResponse } from "next/server";
import { parseHeliusTrades } from "../../../../lib/helius-transactions";

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const address = requestUrl.searchParams.get("address");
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

  const transactionsUrl = new URL("/api/wallet/transactions", requestUrl);
  transactionsUrl.searchParams.set("address", address);

  const response = await fetch(transactionsUrl);
  const transactions = await response.json();

  if (!response.ok) {
    return NextResponse.json(transactions, { status: response.status });
  }

  const trades = await parseHeliusTrades(transactions, heliusApiKey);

  return NextResponse.json(trades);
}
