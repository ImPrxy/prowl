import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

const LAMPORTS_PER_SOL = 1_000_000_000;

type TokenTransfer = {
  symbol?: string;
  tokenSymbol?: string;
};

type NativeTransfer = {
  amount?: number;
  fromUserAccount?: string;
  toUserAccount?: string;
};

type HeliusTransaction = {
  accountData?: Array<{ account?: string }>;
  events?: {
    swap?: {
      nativeInput?: { amount?: number };
      nativeOutput?: { amount?: number };
      tokenInputs?: TokenTransfer[];
      tokenOutputs?: TokenTransfer[];
    };
  };
  feePayer?: string;
  nativeTransfers?: NativeTransfer[];
  signature?: string;
  timestamp?: number;
  tokenTransfers?: TokenTransfer[];
  type?: string;
};

type LiveTradeRow = {
  wallet_address: string;
  token_symbol: string | null;
  sol_amount: number;
  trade_type: string;
  timestamp: string;
  signature: string;
};

function getSupabaseServerClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) {
    throw new Error("Missing Supabase environment variables.");
  }

  return createClient(supabaseUrl, supabaseKey);
}

function normalizeTransactions(payload: unknown): HeliusTransaction[] {
  if (Array.isArray(payload)) {
    return payload as HeliusTransaction[];
  }

  if (
    typeof payload === "object" &&
    payload !== null &&
    "transactions" in payload &&
    Array.isArray(payload.transactions)
  ) {
    return payload.transactions as HeliusTransaction[];
  }

  return [];
}

function getWalletAddress(transaction: HeliusTransaction) {
  return (
    transaction.feePayer ??
    transaction.nativeTransfers?.[0]?.fromUserAccount ??
    transaction.nativeTransfers?.[0]?.toUserAccount ??
    transaction.accountData?.[0]?.account ??
    null
  );
}

function getTokenSymbol(transaction: HeliusTransaction) {
  const tokenTransfers = [
    ...(transaction.tokenTransfers ?? []),
    ...(transaction.events?.swap?.tokenInputs ?? []),
    ...(transaction.events?.swap?.tokenOutputs ?? [])
  ];

  for (const transfer of tokenTransfers) {
    const symbol = transfer.tokenSymbol ?? transfer.symbol;

    if (symbol) {
      return symbol;
    }
  }

  return null;
}

function getSolAmount(transaction: HeliusTransaction) {
  const nativeSwapAmount =
    transaction.events?.swap?.nativeInput?.amount ??
    transaction.events?.swap?.nativeOutput?.amount;

  if (typeof nativeSwapAmount === "number") {
    return Math.abs(nativeSwapAmount) / LAMPORTS_PER_SOL;
  }

  const nativeTransferLamports = (transaction.nativeTransfers ?? []).reduce(
    (total, transfer) => total + Math.abs(transfer.amount ?? 0),
    0
  );

  return nativeTransferLamports / LAMPORTS_PER_SOL;
}

function toLiveTradeRow(transaction: HeliusTransaction): LiveTradeRow | null {
  const walletAddress = getWalletAddress(transaction);

  if (!transaction.signature || !walletAddress) {
    return null;
  }

  return {
    wallet_address: walletAddress,
    token_symbol: getTokenSymbol(transaction),
    sol_amount: getSolAmount(transaction),
    trade_type: transaction.type ?? "UNKNOWN",
    timestamp: new Date((transaction.timestamp ?? Date.now() / 1000) * 1000)
      .toISOString(),
    signature: transaction.signature
  };
}

export async function POST(request: Request) {
  const payload = await request.json();
  const rows = normalizeTransactions(payload)
    .map(toLiveTradeRow)
    .filter((row): row is LiveTradeRow => Boolean(row));

  if (rows.length === 0) {
    return NextResponse.json({ received: true, stored: 0 }, { status: 200 });
  }

  const supabase = getSupabaseServerClient();
  const { error } = await supabase
    .from("live_trades")
    .upsert(rows, { onConflict: "signature" });

  if (error) {
    console.error("Failed to store Helius webhook trades:", error);
    return NextResponse.json(
      { error: "Failed to store live trades" },
      { status: 500 }
    );
  }

  return NextResponse.json(
    { received: true, stored: rows.length },
    { status: 200 }
  );
}
