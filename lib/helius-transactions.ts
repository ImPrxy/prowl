const LAMPORTS_PER_SOL = 1_000_000_000;
const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

type JsonRecord = Record<string, unknown>;

type HeliusTokenTransfer = {
  fromUserAccount?: string;
  mint?: string;
  tokenMint?: string;
  tokenSymbol?: string;
  symbol?: string;
};

type HeliusNativeTransfer = {
  amount?: number;
};

type HeliusSwapAmount = {
  amount?: number;
};

type HeliusSwapEvent = {
  nativeInput?: HeliusSwapAmount;
  nativeOutput?: HeliusSwapAmount;
  tokenInputs?: HeliusTokenTransfer[];
  tokenOutputs?: HeliusTokenTransfer[];
};

type HeliusAccountData = {
  account?: string;
  nativeBalanceChange?: number;
};

type HeliusTransaction = {
  accountData?: HeliusAccountData[];
  feePayer?: string;
  signature?: string;
  timestamp?: number;
  type?: string;
  tokenTransfers?: HeliusTokenTransfer[];
  nativeTransfers?: HeliusNativeTransfer[];
  events?: {
    swap?: HeliusSwapEvent;
  };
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

export type CleanTrade = {
  signature: string;
  timestamp: number | null;
  type: string;
  side: "BUY" | "SELL" | null;
  tokenMint: string | null;
  tokenSymbol: string | null;
  nativeSolAmount: number;
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null;
}

function getTokenTransfers(transaction: HeliusTransaction) {
  const swapTransfers = [
    ...(transaction.events?.swap?.tokenInputs ?? []),
    ...(transaction.events?.swap?.tokenOutputs ?? [])
  ];

  return [...(transaction.tokenTransfers ?? []), ...swapTransfers];
}

function getInlineTokenSymbol(transaction: HeliusTransaction) {
  const tokenTransfers = getTokenTransfers(transaction);

  for (const transfer of tokenTransfers) {
    const symbol = transfer.tokenSymbol ?? transfer.symbol;

    if (symbol) {
      return symbol;
    }
  }

  return null;
}

function getNonSolTokenMint(transaction: HeliusTransaction) {
  const tokenTransfers = getTokenTransfers(transaction);

  for (const transfer of tokenTransfers) {
    const mint = transfer.mint ?? transfer.tokenMint;

    if (mint && mint !== WRAPPED_SOL_MINT) {
      return mint;
    }
  }

  return null;
}

function getAssetSymbol(asset: HeliusAssetResponse) {
  return (
    asset.result?.token_info?.symbol ??
    asset.result?.content?.metadata?.symbol ??
    null
  );
}

async function resolveTokenSymbol(
  mint: string | null,
  heliusApiKey: string,
  cache: Map<string, string | null>
) {
  if (!mint) {
    return null;
  }

  if (cache.has(mint)) {
    return cache.get(mint) ?? null;
  }

  const response = await fetch(
    `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(
      heliusApiKey
    )}`,
    {
      body: JSON.stringify({
        id: "prowl-token-symbol",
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
    cache.set(mint, null);
    return null;
  }

  const asset = (await response.json()) as HeliusAssetResponse;
  const symbol = getAssetSymbol(asset);
  cache.set(mint, symbol);

  return symbol;
}

function getFeePayerNativeBalanceChange(transaction: HeliusTransaction) {
  if (!transaction.feePayer) {
    return null;
  }

  const feePayerAccountData = (transaction.accountData ?? []).find(
    (accountData) => accountData.account === transaction.feePayer
  );

  return typeof feePayerAccountData?.nativeBalanceChange === "number"
    ? feePayerAccountData.nativeBalanceChange
    : null;
}

function getNativeSolAmount(transaction: HeliusTransaction) {
  const nativeBalanceChange = getFeePayerNativeBalanceChange(transaction);

  if (typeof nativeBalanceChange === "number") {
    return Math.abs(nativeBalanceChange / LAMPORTS_PER_SOL);
  }

  const nativeSwapAmounts = [
    transaction.events?.swap?.nativeInput?.amount,
    transaction.events?.swap?.nativeOutput?.amount
  ].filter((amount): amount is number => typeof amount === "number");

  if (nativeSwapAmounts.length > 0) {
    return (
      nativeSwapAmounts.reduce((total, amount) => total + Math.abs(amount), 0) /
      LAMPORTS_PER_SOL
    );
  }

  const nativeTransferLamports = (transaction.nativeTransfers ?? []).reduce(
    (total, transfer) => total + Math.abs(transfer.amount ?? 0),
    0
  );

  return nativeTransferLamports / LAMPORTS_PER_SOL;
}

function getTradeSide(transaction: HeliusTransaction): "BUY" | "SELL" | null {
  const nativeBalanceChange = getFeePayerNativeBalanceChange(transaction);

  if (typeof nativeBalanceChange === "number") {
    return nativeBalanceChange > 0 ? "SELL" : "BUY";
  }

  if (
    transaction.feePayer &&
    (transaction.tokenTransfers ?? []).some(
      (transfer) => transfer.fromUserAccount === transaction.feePayer
    )
  ) {
    return "SELL";
  }

  if (typeof transaction.events?.swap?.nativeInput?.amount === "number") {
    return "BUY";
  }

  if (typeof transaction.events?.swap?.nativeOutput?.amount === "number") {
    return "SELL";
  }

  return null;
}

export async function parseHeliusTrades(
  rawTransactions: unknown,
  heliusApiKey: string
): Promise<CleanTrade[]> {
  if (!Array.isArray(rawTransactions)) {
    return [];
  }

  const symbolCache = new Map<string, string | null>();
  const swapTransactions = rawTransactions
    .filter(isRecord)
    .map((transaction): HeliusTransaction => transaction)
    .filter((transaction) => transaction.type === "SWAP");

  const trades = await Promise.all(
    swapTransactions.map(async (transaction) => {
      const mint = getNonSolTokenMint(transaction);
      const tokenSymbol =
        getInlineTokenSymbol(transaction) ??
        (await resolveTokenSymbol(mint, heliusApiKey, symbolCache));

      return {
        signature: transaction.signature ?? "",
        timestamp: transaction.timestamp ?? null,
        type: transaction.type ?? "SWAP",
        side: getTradeSide(transaction),
        tokenMint: mint,
        tokenSymbol,
        nativeSolAmount: getNativeSolAmount(transaction)
      };
    })
  );

  return trades.filter((trade) => trade.signature);
}
