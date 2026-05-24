import { NextResponse } from "next/server";
import { getSupabaseAdminClient } from "@/lib/supabaseAdmin";
import {
  ingestAndReprocessWalletTrades,
  type IncomingHistoricalTrade
} from "@/lib/incrementalHistorical";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const LAMPORTS_PER_SOL = 1_000_000_000;
const MIN_TRADE_SOL_AMOUNT = 0.01;
const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

type TokenTransfer = {
  fromUserAccount?: string;
  mint?: string;
  symbol?: string;
  toUserAccount?: string;
  tokenAmount?: number;
  tokenMint?: string;
  tokenSymbol?: string;
};

type NativeTransfer = {
  amount?: number;
  fromUserAccount?: string;
  toUserAccount?: string;
};

type TokenBalanceChange = {
  mint?: string;
  rawTokenAmount?: {
    tokenAmount?: string;
  };
  userAccount?: string;
};

type AccountData = {
  account?: string;
  nativeBalanceChange?: number;
  tokenBalanceChanges?: TokenBalanceChange[];
};

type HeliusTransaction = {
  accountData?: AccountData[];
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
  token_mint: string | null;
  token_amount: number | null;
  sol_amount: number;
  trade_type: string;
  timestamp: string;
  signature: string;
  session_id?: string | null;
};

type HeliusAssetResponse = {
  result?: {
    content?: {
      metadata?: {
        symbol?: string;
      };
    };
    mint_extensions?: {
      metadata?: {
        symbol?: string;
      };
    };
    token_info?: {
      symbol?: string;
    };
  };
};

type TradeDirectionResult = {
  reason: string;
  tradeType: "BUY" | "SELL";
};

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

function logWebhookPayloadDetails(payload: unknown) {
  const transactions = normalizeTransactions(payload);

  console.log(
    "[Helius Webhook] Full raw request body:",
    JSON.stringify(payload, null, 2)
  );
  console.log("[Helius Webhook] Transaction count:", transactions.length);

  transactions.forEach((transaction, index) => {
    const label = `[Helius Webhook] Transaction ${index + 1}`;

    console.log(`${label} - full transaction object:`);
    console.log(JSON.stringify(transaction, null, 2));
    console.log(`${label} - tokenTransfers:`);
    console.log(JSON.stringify(transaction.tokenTransfers ?? [], null, 2));
    console.log(`${label} - nativeTransfers:`);
    console.log(JSON.stringify(transaction.nativeTransfers ?? [], null, 2));
    console.log(`${label} - accountData:`);
    console.log(JSON.stringify(transaction.accountData ?? [], null, 2));
  });
}

function getTokenMint(transfer: TokenTransfer) {
  return transfer.mint ?? transfer.tokenMint ?? null;
}

function isWrappedSolMint(mint: string | null) {
  return mint === WRAPPED_SOL_MINT;
}

function getAllTokenTransfers(transaction: HeliusTransaction) {
  const swapTransfers = [
    ...(transaction.events?.swap?.tokenInputs ?? []),
    ...(transaction.events?.swap?.tokenOutputs ?? [])
  ];

  return [...(transaction.tokenTransfers ?? []), ...swapTransfers];
}

function getWalletMemecoinTransfer(
  transaction: HeliusTransaction,
  walletAddress: string
) {
  const walletTransfer = getAllTokenTransfers(transaction).find((transfer) => {
    const mint = getTokenMint(transfer);

    return (
      Boolean(mint) &&
      !isWrappedSolMint(mint) &&
      (transfer.fromUserAccount === walletAddress ||
        transfer.toUserAccount === walletAddress)
    );
  });

  if (walletTransfer) {
    return walletTransfer;
  }

  const walletBalanceChange = (transaction.accountData ?? [])
    .flatMap((account) => account.tokenBalanceChanges ?? [])
    .find(
      (change) =>
        change.userAccount === walletAddress &&
        change.mint &&
        !isWrappedSolMint(change.mint)
    );

  if (!walletBalanceChange?.mint) {
    return null;
  }

  const rawAmount = Number(walletBalanceChange.rawTokenAmount?.tokenAmount ?? 0);
  const sentTokens = rawAmount < 0;
  const decimals = Number(
    (walletBalanceChange.rawTokenAmount as { decimals?: number } | undefined)?.decimals ?? 0
  );
  const adjustedTokenAmount = Number.isFinite(decimals)
    ? Math.abs(rawAmount) / Math.pow(10, decimals)
    : undefined;

  return {
    fromUserAccount: sentTokens ? walletAddress : undefined,
    mint: walletBalanceChange.mint,
    toUserAccount: sentTokens ? undefined : walletAddress,
    tokenAmount: Number.isFinite(adjustedTokenAmount) ? adjustedTokenAmount : undefined
  };
}

function getAssetSymbol(asset: HeliusAssetResponse) {
  return (
    asset.result?.token_info?.symbol ??
    asset.result?.content?.metadata?.symbol ??
    asset.result?.mint_extensions?.metadata?.symbol ??
    null
  );
}

async function resolveTokenSymbol(mint: string) {
  const heliusApiKey = process.env.HELIUS_API_KEY;

  if (!heliusApiKey) {
    console.error("========== DAS ERROR: Missing HELIUS_API_KEY ==========");
    return null;
  }

  try {
    const response = await fetch(
      `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(
        heliusApiKey
      )}`,
      {
        body: JSON.stringify({
          id: 1,
          jsonrpc: "2.0",
          method: "getAsset",
          params: {
            id: mint
          }
        }),
        headers: {
          "Content-Type": "application/json"
        },
        method: "POST"
      }
    );

    const asset = (await response.json()) as HeliusAssetResponse;

    console.log(
      "========== DAS API RESPONSE: ==========",
      JSON.stringify(asset, null, 2)
    );

    if (!response.ok) {
      console.error("========== DAS ERROR: Non-OK response ==========", {
        mint,
        status: response.status,
        statusText: response.statusText
      });
      return null;
    }

    const symbol = getAssetSymbol(asset);
    console.log("========== DAS SYMBOL EXTRACTED: ==========", symbol);

    return symbol;
  } catch (error) {
    console.error("========== DAS ERROR: ==========", error);
    return null;
  }
}

function getTradeDirection(
  transaction: HeliusTransaction,
  walletAddress: string
): TradeDirectionResult | null {
  const memecoinTransfer = getWalletMemecoinTransfer(transaction, walletAddress);

  if (memecoinTransfer?.fromUserAccount === walletAddress) {
    return {
      reason: "wallet sent memecoin in tokenTransfers",
      tradeType: "SELL"
    };
  }

  if (memecoinTransfer?.toUserAccount === walletAddress) {
    return {
      reason: "wallet received memecoin in tokenTransfers",
      tradeType: "BUY"
    };
  }

  const nativeBalanceChange =
    (transaction.accountData ?? []).find((account) => account.account === walletAddress)
      ?.nativeBalanceChange ?? 0;

  if (nativeBalanceChange > 0) {
    return {
      reason: "native balance increased (received SOL)",
      tradeType: "SELL"
    };
  }

  if (nativeBalanceChange < 0) {
    return {
      reason: "native balance decreased (spent SOL)",
      tradeType: "BUY"
    };
  }

  return null;
}

function getSolAmount(transaction: HeliusTransaction, walletAddress: string) {
  const feePayerAccountData = (transaction.accountData ?? []).find(
    (account) => account.account === walletAddress
  );
  const nativeBalanceChange = feePayerAccountData?.nativeBalanceChange ?? 0;

  console.log(
    "========== NATIVE BALANCE CHANGE FOR FEEPAYER: ==========",
    nativeBalanceChange
  );

  return Math.abs(nativeBalanceChange / LAMPORTS_PER_SOL);
}

function getRecognizableTokenSymbol(symbol: string | null) {
  const normalizedSymbol = symbol?.trim();

  return normalizedSymbol && normalizedSymbol.length <= 10
    ? normalizedSymbol
    : null;
}

function getMintFallbackSymbol(mint: string) {
  const trimmedMint = mint.trim();

  if (!trimmedMint) {
    return null;
  }

  const withoutPumpSuffix = trimmedMint.replace(/pump$/i, "");
  const shortLabel = withoutPumpSuffix.slice(-6).toUpperCase();

  return shortLabel.length >= 4 ? shortLabel : null;
}

function resolveDisplaySymbol(
  dasSymbol: string | null,
  transfer: TokenTransfer | null,
  mint: string
) {
  const inlineSymbol = transfer?.tokenSymbol ?? transfer?.symbol ?? null;

  return (
    getRecognizableTokenSymbol(dasSymbol) ??
    getRecognizableTokenSymbol(inlineSymbol) ??
    getMintFallbackSymbol(mint)
  );
}

async function toLiveTradeRow(
  transaction: HeliusTransaction
): Promise<LiveTradeRow | null> {
  const walletAddress = transaction.feePayer;
  const memecoinTransfer = walletAddress
    ? getWalletMemecoinTransfer(transaction, walletAddress)
    : null;
  const tokenMint = memecoinTransfer ? getTokenMint(memecoinTransfer) : null;

  console.log("========== FEATURE PAYER: ==========", walletAddress);
  console.log("========== MINT ADDRESS: ==========", tokenMint);
  console.log("========== HELIUS TYPE: ==========", transaction.type);

  if (!transaction.signature || !walletAddress || !tokenMint) {
    return null;
  }

  const tradeDirection = getTradeDirection(transaction, walletAddress);

  if (!tradeDirection) {
    console.log(
      "========== TRADE DIRECTION: ==========",
      "UNKNOWN - feePayer was not found sending tokens in tokenTransfers or sending SOL in nativeTransfers"
    );
    return null;
  }

  console.log(
    "========== TRADE DIRECTION: ==========",
    `${tradeDirection.tradeType} - ${tradeDirection.reason}`
  );

  const tokenSymbol = await resolveTokenSymbol(tokenMint);
  const solAmount = getSolAmount(transaction, walletAddress);
  const displaySymbol = resolveDisplaySymbol(
    tokenSymbol,
    memecoinTransfer,
    tokenMint
  );

  if (solAmount < MIN_TRADE_SOL_AMOUNT) {
    console.log("========== FILTERED SMALL SOL AMOUNT: ==========", {
      signature: transaction.signature,
      solAmount
    });
    return null;
  }

  if (!displaySymbol) {
    console.log("========== FILTERED UNRECOGNIZABLE TOKEN SYMBOL: ==========", {
      signature: transaction.signature,
      tokenSymbol
    });
    return null;
  }

  const rawTokenAmount = memecoinTransfer?.tokenAmount;
  const tokenAmount =
    typeof rawTokenAmount === "number" &&
    Number.isFinite(rawTokenAmount) &&
    rawTokenAmount > 0
      ? rawTokenAmount
      : null;

  const row: LiveTradeRow = {
    wallet_address: walletAddress,
    token_symbol: displaySymbol,
    token_mint: tokenMint,
    token_amount: tokenAmount,
    sol_amount: solAmount,
    trade_type: tradeDirection.tradeType,
    timestamp: new Date((transaction.timestamp ?? Date.now() / 1000) * 1000)
      .toISOString(),
    signature: transaction.signature
  };

  console.log(
    "========== LIVE TRADE ROW TO UPSERT: ==========",
    JSON.stringify(row, null, 2)
  );

  return row;
}

function toIncomingHistoricalTrade(
  row: LiveTradeRow & { session_id?: string | null }
): IncomingHistoricalTrade | null {
  if (!row.token_mint || !row.token_amount || row.token_amount <= 0) {
    return null;
  }

  const ts = Math.floor(new Date(row.timestamp).getTime() / 1000);
  if (!Number.isFinite(ts)) {
    return null;
  }

  return {
    signature: row.signature,
    wallet_address: row.wallet_address,
    ts,
    token_mint: row.token_mint,
    token_symbol: row.token_symbol,
    side: row.trade_type === "SELL" ? "SELL" : "BUY",
    token_amount: row.token_amount,
    sol_amount: row.sol_amount,
    quote_currency: "SOL",
    session_id: row.session_id ?? null
  };
}

export async function POST(request: Request) {
  const payload = await request.json();
  logWebhookPayloadDetails(payload);

  const rows = (
    await Promise.all(normalizeTransactions(payload).map(toLiveTradeRow))
  ).filter((row): row is LiveTradeRow => Boolean(row));

  if (rows.length === 0) {
    return NextResponse.json({ received: true, stored: 0 }, { status: 200 });
  }

  const supabaseAdmin = getSupabaseAdminClient();
  const sessionIdsToUpdate = new Set<string>();

  const rowsWithSessions = await Promise.all(
    rows.map(async (row) => {
      const { data: activeSession, error: sessionLookupError } = await supabaseAdmin
        .from("sessions")
        .select("id")
        .eq("wallet_address", row.wallet_address)
        .eq("status", "active")
        .order("started_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (sessionLookupError) {
        console.error("========== SESSION LOOKUP ERROR: ==========", sessionLookupError);
      }

      const sessionId = activeSession?.id ?? null;

      if (!sessionId) {
        console.log("========== NO ACTIVE SESSION FOR WALLET: ==========", row.wallet_address);
      } else {
        sessionIdsToUpdate.add(sessionId);
      }

      return {
        ...row,
        session_id: sessionId
      };
    })
  );

  console.log(
    "========== LIVE TRADE ROWS SENT TO SUPABASE: ==========",
    JSON.stringify(rowsWithSessions, null, 2)
  );
  rowsWithSessions.forEach((row) => {
    console.log("========== SYMBOL BEING SAVED: ==========", row.token_symbol);
  });

  const upsertResponse = await supabaseAdmin
    .from("live_trades")
    .upsert(rowsWithSessions, {
      onConflict: "signature",
      ignoreDuplicates: true
    })
    .select();

  console.log(
    "========== SUPABASE UPSERT RESPONSE: ==========",
    JSON.stringify(upsertResponse, null, 2)
  );

  if (upsertResponse.error) {
    console.error("Failed to store Helius webhook trades:", upsertResponse.error);
    return NextResponse.json(
      { error: "Failed to store live trades" },
      { status: 500 }
    );
  }

  const historicalIncoming = rowsWithSessions
    .map(toIncomingHistoricalTrade)
    .filter((row): row is IncomingHistoricalTrade => Boolean(row));

  if (historicalIncoming.length === 0 && rowsWithSessions.length > 0) {
    console.warn(
      "[Helius Webhook] Skipped historical sync — missing token_amount on live trade row(s):",
      rowsWithSessions.map((row) => ({
        signature: row.signature,
        token_mint: row.token_mint,
        token_amount: row.token_amount,
        sol_amount: row.sol_amount
      }))
    );
  } else if (historicalIncoming.length > 0) {
    console.log(
      `[Helius Webhook] Starting historical sync for ${historicalIncoming.length} trade(s)...`
    );
    try {
      const historicalResults = await ingestAndReprocessWalletTrades(
        historicalIncoming
      );
      console.log(
        "[Helius Webhook] Historical sync complete:",
        JSON.stringify(historicalResults)
      );
    } catch (historicalError) {
      // Best-effort: live feed must succeed even if historical pipeline fails.
      console.error(
        "[Helius Webhook] Historical sync failed:",
        historicalError
      );
    }
  }

  const appUrl =
    process.env.NEXT_PUBLIC_APP_URL ??
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:3000");

  await Promise.all(
    [...sessionIdsToUpdate].map((sessionId) =>
      fetch(`${appUrl}/api/sessions/activity`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId })
      }).catch((activityError) => {
        console.error("Failed to update session activity:", activityError);
      })
    )
  );

  return NextResponse.json(
    {
      received: true,
      stored: rowsWithSessions.length,
      historical_synced: historicalIncoming.length
    },
    { status: 200 }
  );
}
