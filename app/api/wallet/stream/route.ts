import { NextResponse } from "next/server";
import WebSocket from "ws";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const LAMPORTS_PER_SOL = 1_000_000_000;
const MIN_TRADE_SOL_AMOUNT = 0.01;
const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

type HeliusTokenTransfer = {
  fromUserAccount?: string;
  mint?: string;
  symbol?: string;
  toUserAccount?: string;
  tokenAmount?: number;
  tokenMint?: string;
  tokenSymbol?: string;
};

type HeliusTransaction = {
  accountData?: Array<{
    account?: string;
    nativeBalanceChange?: number;
  }>;
  feePayer?: string;
  signature?: string;
  timestamp?: number;
  tokenTransfers?: HeliusTokenTransfer[];
  type?: string;
};

type HeliusAssetResponse = {
  result?: {
    content?: {
      metadata?: {
        symbol?: string;
      };
    };
    token_info?: {
      symbol?: string;
    };
  };
};

type LogsNotification = {
  method?: string;
  params?: {
    result?: {
      value?: {
        signature?: string;
      };
    };
  };
};

type StreamTrade = {
  id: string;
  signature: string;
  sol_amount: number;
  timestamp: string;
  token_amount: number | null;
  token_mint: string | null;
  token_symbol: string | null;
  trade_type: "BUY" | "SELL";
  wallet_address: string;
};

function getAssetSymbol(asset: HeliusAssetResponse) {
  return (
    asset.result?.token_info?.symbol ??
    asset.result?.content?.metadata?.symbol ??
    null
  );
}

function getTokenMint(transaction: HeliusTransaction) {
  const transfer = transaction.tokenTransfers?.find((tokenTransfer) => {
    const mint = tokenTransfer.mint ?? tokenTransfer.tokenMint;

    return mint && mint !== WRAPPED_SOL_MINT;
  });

  return transfer?.mint ?? transfer?.tokenMint ?? null;
}

function getTokenAmount(transaction: HeliusTransaction, walletAddress: string) {
  const transfer = transaction.tokenTransfers?.find((tokenTransfer) => {
    const mint = tokenTransfer.mint ?? tokenTransfer.tokenMint;

    return (
      mint &&
      mint !== WRAPPED_SOL_MINT &&
      (tokenTransfer.fromUserAccount === walletAddress ||
        tokenTransfer.toUserAccount === walletAddress)
    );
  });

  return typeof transfer?.tokenAmount === "number" ? transfer.tokenAmount : null;
}

async function resolveTokenSymbol(mint: string, heliusApiKey: string) {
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

    if (!response.ok) {
      return null;
    }

    return getAssetSymbol((await response.json()) as HeliusAssetResponse);
  } catch (error) {
    console.error("STREAM DAS ERROR:", error);
    return null;
  }
}

async function fetchEnhancedTransaction(signature: string, heliusApiKey: string) {
  const response = await fetch(
    `https://api.helius.xyz/v0/transactions?api-key=${encodeURIComponent(
      heliusApiKey
    )}`,
    {
      body: JSON.stringify({
        transactions: [signature]
      }),
      headers: {
        "Content-Type": "application/json"
      },
      method: "POST"
    }
  );

  if (!response.ok) {
    throw new Error(`Helius transaction fetch failed: ${response.status}`);
  }

  const transactions = (await response.json()) as HeliusTransaction[];

  return transactions[0] ?? null;
}

function getSolAmount(transaction: HeliusTransaction, walletAddress: string) {
  const accountData = (transaction.accountData ?? []).find(
    (account) => account.account === walletAddress
  );

  return Math.abs((accountData?.nativeBalanceChange ?? 0) / LAMPORTS_PER_SOL);
}

function getTradeType(
  transaction: HeliusTransaction,
  walletAddress: string
): "BUY" | "SELL" {
  const sentToken = (transaction.tokenTransfers ?? []).some(
    (transfer) => transfer.fromUserAccount === walletAddress
  );

  if (sentToken) {
    return "SELL";
  }

  const nativeBalanceChange = (transaction.accountData ?? []).find(
    (account) => account.account === walletAddress
  )?.nativeBalanceChange;

  return typeof nativeBalanceChange === "number" && nativeBalanceChange > 0
    ? "SELL"
    : "BUY";
}

function getRecognizableTokenSymbol(symbol: string | null) {
  const normalizedSymbol = symbol?.trim();

  return normalizedSymbol && normalizedSymbol.length <= 10
    ? normalizedSymbol
    : null;
}

async function parseStreamTrade(
  signature: string,
  walletAddress: string,
  heliusApiKey: string
): Promise<StreamTrade | null> {
  const transaction = await fetchEnhancedTransaction(signature, heliusApiKey);

  if (!transaction?.signature || transaction.type !== "SWAP") {
    return null;
  }

  const mint = getTokenMint(transaction);
  const tokenSymbol = mint ? await resolveTokenSymbol(mint, heliusApiKey) : null;
  const solAmount = getSolAmount(transaction, walletAddress);
  const recognizableTokenSymbol = getRecognizableTokenSymbol(tokenSymbol);

  if (solAmount < MIN_TRADE_SOL_AMOUNT || !recognizableTokenSymbol) {
    return null;
  }

  return {
    id: transaction.signature,
    signature: transaction.signature,
    sol_amount: solAmount,
    timestamp: new Date((transaction.timestamp ?? Date.now() / 1000) * 1000)
      .toISOString(),
    token_amount: getTokenAmount(transaction, walletAddress),
    token_mint: mint,
    token_symbol: recognizableTokenSymbol,
    trade_type: getTradeType(transaction, walletAddress),
    wallet_address: walletAddress
  };
}

function encodeSse(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const walletAddress = requestUrl.searchParams.get("address")?.trim();
  const heliusApiKey = process.env.HELIUS_API_KEY;

  if (!walletAddress) {
    return NextResponse.json(
      { error: "Missing wallet address." },
      { status: 400 }
    );
  }

  if (!heliusApiKey) {
    return NextResponse.json(
      { error: "Missing HELIUS_API_KEY." },
      { status: 500 }
    );
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      let isClosed = false;
      const seenSignatures = new Set<string>();
      const socket = new WebSocket(
        `wss://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(
          heliusApiKey
        )}`
      );

      const send = (event: string, data: unknown) => {
        if (!isClosed) {
          controller.enqueue(encoder.encode(encodeSse(event, data)));
        }
      };

      const heartbeat = setInterval(() => {
        send("ping", { timestamp: new Date().toISOString() });
      }, 25_000);

      const close = () => {
        if (isClosed) {
          return;
        }

        isClosed = true;
        clearInterval(heartbeat);
        socket.close();
        controller.close();
      };

      request.signal.addEventListener("abort", close);

      socket.on("open", () => {
        send("ready", { walletAddress });
        socket.send(
          JSON.stringify({
            id: 1,
            jsonrpc: "2.0",
            method: "logsSubscribe",
            params: [
              {
                mentions: [walletAddress]
              },
              {
                commitment: "confirmed"
              }
            ]
          })
        );
      });

      socket.on("message", async (data) => {
        try {
          const message = JSON.parse(data.toString()) as LogsNotification;
          const signature = message.params?.result?.value?.signature;

          if (!signature || seenSignatures.has(signature)) {
            return;
          }

          seenSignatures.add(signature);

          const trade = await parseStreamTrade(
            signature,
            walletAddress,
            heliusApiKey
          );

          if (trade) {
            send("trade", trade);
          }
        } catch (error) {
          console.error("STREAM PARSE ERROR:", error);
          send("error", { message: "Failed to parse streamed transaction." });
        }
      });

      socket.on("error", (error) => {
        console.error("HELIUS WEBSOCKET ERROR:", error);
        send("error", { message: "Helius WebSocket error." });
      });

      socket.on("close", () => {
        close();
      });
    }
  });

  return new Response(stream, {
    headers: {
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Content-Type": "text/event-stream"
    }
  });
}
