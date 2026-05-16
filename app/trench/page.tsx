"use client";

import { Check, Pencil } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ProwlNavbar } from "../prowl-navbar";
import { useWalletProfile } from "../wallet-profile-context";

const LAMPORTS_PER_SOL = 1_000_000_000;

type TradeEntry = {
  id: string;
  token: string;
  amountSol: number;
  pnlSol: number;
  side: "BUY" | "SELL";
  timestamp: Date;
};

type OwlWarning = {
  id: string;
  message: string;
  timestamp: Date;
};

type HeliusTokenTransfer = {
  fromUserAccount?: string;
  mint?: string;
  tokenMint?: string;
  tokenSymbol?: string;
  toUserAccount?: string;
  symbol?: string;
};

type HeliusNativeTransfer = {
  amount?: number;
  fromUserAccount?: string;
  toUserAccount?: string;
};

type HeliusSwapAmount = {
  amount?: number;
};

type HeliusTransaction = {
  feePayer?: string;
  signature?: string;
  timestamp?: number;
  type?: string;
  tokenTransfers?: HeliusTokenTransfer[];
  nativeTransfers?: HeliusNativeTransfer[];
  events?: {
    swap?: {
      nativeInput?: HeliusSwapAmount;
      nativeOutput?: HeliusSwapAmount;
      tokenInputs?: HeliusTokenTransfer[];
      tokenOutputs?: HeliusTokenTransfer[];
    };
  };
};

const TEST_WARNING =
  "You have a 13% win rate on tokens above 500k mcap - trade wisely.";

function formatTime(date: Date) {
  return new Intl.DateTimeFormat("en", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(date);
}

function formatWatchedAddress(address?: string) {
  if (!address) {
    return "No wallet selected";
  }

  if (address.length <= 12) {
    return address;
  }

  return `${address.slice(0, 4)}...${address.slice(-4)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getTokenTransfers(transaction: HeliusTransaction) {
  return [
    ...(transaction.tokenTransfers ?? []),
    ...(transaction.events?.swap?.tokenInputs ?? []),
    ...(transaction.events?.swap?.tokenOutputs ?? [])
  ];
}

function getTokenSymbol(transaction: HeliusTransaction) {
  for (const transfer of getTokenTransfers(transaction)) {
    const symbol = transfer.tokenSymbol ?? transfer.symbol;

    if (symbol) {
      return symbol;
    }
  }

  return "Unknown token";
}

function getTradeSide(
  transaction: HeliusTransaction,
  watchedWalletAddress: string
): "BUY" | "SELL" {
  const walletAddress = transaction.feePayer ?? watchedWalletAddress;

  if (walletAddress) {
    const sentToken = (transaction.tokenTransfers ?? []).some(
      (transfer) => transfer.fromUserAccount === walletAddress
    );

    if (sentToken) {
      return "SELL";
    }

    const sentSol = (transaction.nativeTransfers ?? []).some(
      (transfer) =>
        transfer.fromUserAccount === walletAddress && (transfer.amount ?? 0) > 0
    );

    if (sentSol) {
      return "BUY";
    }
  }

  if (typeof transaction.events?.swap?.nativeInput?.amount === "number") {
    return "BUY";
  }

  if (typeof transaction.events?.swap?.nativeOutput?.amount === "number") {
    return "SELL";
  }

  return "BUY";
}

function getNativeSolAmount(
  transaction: HeliusTransaction,
  watchedWalletAddress: string
) {
  const walletAddress = transaction.feePayer ?? watchedWalletAddress;
  const lamportsSentByWallet = (transaction.nativeTransfers ?? []).reduce(
    (total, transfer) => {
      if (!walletAddress || transfer.fromUserAccount !== walletAddress) {
        return total;
      }

      return total + (transfer.amount ?? 0);
    },
    0
  );

  if (lamportsSentByWallet > 0) {
    return lamportsSentByWallet / LAMPORTS_PER_SOL;
  }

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

function parseLiveTrade(
  transaction: HeliusTransaction,
  watchedWalletAddress: string
): TradeEntry | null {
  if (!transaction.signature || transaction.type !== "SWAP") {
    return null;
  }

  const side = getTradeSide(transaction, watchedWalletAddress);
  const amountSol = getNativeSolAmount(transaction, watchedWalletAddress);

  return {
    id: transaction.signature,
    token: getTokenSymbol(transaction),
    amountSol,
    pnlSol: side === "SELL" ? amountSol : -amountSol,
    side,
    timestamp: new Date((transaction.timestamp ?? Date.now() / 1000) * 1000)
  };
}

export default function TrenchPage() {
  const { walletAddress } = useWalletProfile();
  const [trades, setTrades] = useState<TradeEntry[]>([]);
  const [warnings, setWarnings] = useState<OwlWarning[]>([]);
  const [activeWarning, setActiveWarning] = useState<OwlWarning>();
  const [isOwlAlerting, setIsOwlAlerting] = useState(false);
  const [isPollingActive, setIsPollingActive] = useState(false);
  const [watchedWalletAddress, setWatchedWalletAddress] = useState("");
  const [walletDraft, setWalletDraft] = useState("");
  const [isEditingWallet, setIsEditingWallet] = useState(false);
  const latestSeenSignatureRef = useRef<string | null>(null);
  const seenSignaturesRef = useRef<Set<string>>(new Set());

  const sessionPnl = trades.reduce((total, trade) => total + trade.pnlSol, 0);
  const sessionWinRate =
    trades.length === 0
      ? 0
      : (trades.filter((trade) => trade.pnlSol > 0).length / trades.length) *
        100;

  useEffect(() => {
    if (!watchedWalletAddress && walletAddress) {
      setWatchedWalletAddress(walletAddress);
      setWalletDraft(walletAddress);
    }
  }, [walletAddress, watchedWalletAddress]);

  useEffect(() => {
    const warningTimer = window.setTimeout(() => {
      const warning = {
        id: crypto.randomUUID(),
        message: TEST_WARNING,
        timestamp: new Date()
      };

      setWarnings((currentWarnings) => [warning, ...currentWarnings].slice(0, 3));
      setActiveWarning(warning);
      setIsOwlAlerting(true);

      window.setTimeout(() => {
        setActiveWarning(undefined);
        setIsOwlAlerting(false);
      }, 5_000);
    }, 5_000);

    return () => window.clearTimeout(warningTimer);
  }, []);

  const submitWatchedWallet = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const nextAddress = walletDraft.trim();

    if (!nextAddress) {
      return;
    }

    setWatchedWalletAddress(nextAddress);
    setWalletDraft(nextAddress);
    setIsEditingWallet(false);
  };

  const resetToConnectedWallet = () => {
    if (!walletAddress) {
      return;
    }

    setWatchedWalletAddress(walletAddress);
    setWalletDraft(walletAddress);
    setIsEditingWallet(false);
  };

  useEffect(() => {
    latestSeenSignatureRef.current = null;
    seenSignaturesRef.current = new Set();
    setTrades([]);

    if (!watchedWalletAddress) {
      setIsPollingActive(false);
      return;
    }

    const controller = new AbortController();

    const pollTransactions = async () => {
      try {
        setIsPollingActive(true);

        const response = await fetch(
          `/api/wallet/transactions?address=${encodeURIComponent(
            watchedWalletAddress
          )}`,
          { signal: controller.signal }
        );
        const transactions = await response.json();

        if (!response.ok || !Array.isArray(transactions)) {
          throw new Error(
            transactions?.error ?? "Failed to fetch live wallet transactions."
          );
        }

        const parsedTransactions = transactions
          .filter(isRecord)
          .map((transaction): HeliusTransaction => transaction);
        const latestSignature = parsedTransactions[0]?.signature;

        if (!latestSeenSignatureRef.current) {
          latestSeenSignatureRef.current = latestSignature ?? null;
          seenSignaturesRef.current = new Set(
            parsedTransactions
              .map((transaction) => transaction.signature)
              .filter((signature): signature is string => Boolean(signature))
          );
          return;
        }

        const newTransactions = parsedTransactions.filter((transaction) => {
          if (!transaction.signature) {
            return false;
          }

          return !seenSignaturesRef.current.has(transaction.signature);
        });

        if (newTransactions.length === 0) {
          return;
        }

        newTransactions.forEach((transaction) => {
          if (transaction.signature) {
            seenSignaturesRef.current.add(transaction.signature);
          }
        });
        latestSeenSignatureRef.current =
          newTransactions[0]?.signature ?? latestSeenSignatureRef.current;

        const newTrades = newTransactions
          .map((transaction) =>
            parseLiveTrade(transaction, watchedWalletAddress)
          )
          .filter((trade): trade is TradeEntry => Boolean(trade));

        if (newTrades.length > 0) {
          setTrades((currentTrades) => [...newTrades, ...currentTrades]);
        }
      } catch (pollError) {
        if (pollError instanceof DOMException && pollError.name === "AbortError") {
          return;
        }

        console.error("Failed to poll live wallet transactions:", pollError);
      }
    };

    pollTransactions();
    const intervalId = window.setInterval(pollTransactions, 5_000);

    return () => {
      setIsPollingActive(false);
      controller.abort();
      window.clearInterval(intervalId);
    };
  }, [watchedWalletAddress]);

  return (
    <main className="trenchPage">
      <ProwlNavbar activePage="trench" />

      <section className="watchingWalletBar" aria-label="Watched wallet">
        {isEditingWallet ? (
          <form className="watchingWalletForm" onSubmit={submitWatchedWallet}>
            <label className="watchingWalletLabel" htmlFor="watchedWallet">
              Watching
            </label>
            <input
              autoFocus
              className="watchingWalletInput"
              id="watchedWallet"
              onChange={(event) => setWalletDraft(event.target.value)}
              placeholder="Paste wallet address"
              value={walletDraft}
            />
            <button className="watchingWalletConfirm" type="submit">
              <Check aria-hidden="true" size={14} />
              Confirm
            </button>
          </form>
        ) : (
          <div className="watchingWalletDisplay">
            <span>Watching: {formatWatchedAddress(watchedWalletAddress)}</span>
            <button
              aria-label="Edit watched wallet"
              className="watchingWalletEdit"
              onClick={() => {
                setWalletDraft(watchedWalletAddress);
                setIsEditingWallet(true);
              }}
              type="button"
            >
              <Pencil aria-hidden="true" size={14} />
            </button>
          </div>
        )}

        {walletAddress && watchedWalletAddress !== walletAddress ? (
          <button
            className="resetWatchedWallet"
            onClick={resetToConnectedWallet}
            type="button"
          >
            Reset to my wallet
          </button>
        ) : null}
      </section>

      <section className="trenchLayout">
        <section className="owlCompanionCard" aria-label="Owl companion">
          <div className="owlStage">
            {activeWarning ? (
              <div className="owlSpeechBubble">{activeWarning.message}</div>
            ) : null}
            <img
              alt="Prowl owl companion"
              className={isOwlAlerting ? "trenchOwl alerting" : "trenchOwl"}
              height="120"
              src="/ProwlLogoTRANSPARENT.png"
              width="120"
            />
          </div>

          <p className="watchingText">Watching your wallet...</p>

          <div className="sessionStatsGrid" aria-label="Current session stats">
            <article className="sessionStatCard">
              <p className="statLabel">Session PnL</p>
              <p
                className={
                  sessionPnl > 0
                    ? "statValue financialPositive"
                    : sessionPnl < 0
                      ? "statValue financialNegative"
                      : "statValue financialNeutral"
                }
              >
                {sessionPnl.toFixed(4)} SOL
              </p>
            </article>
            <article className="sessionStatCard">
              <p className="statLabel">Trades This Session</p>
              <p className="statValue">{trades.length}</p>
            </article>
            <article className="sessionStatCard">
              <p className="statLabel">Session Win Rate</p>
              <p className="statValue">{sessionWinRate.toFixed(0)}%</p>
            </article>
          </div>
        </section>

        <section className="liveFeedPanel" aria-label="Live trade feed">
          <div className="sectionHeader">
            <div className="liveFeedTitle">
              <span
                className={isPollingActive ? "liveStatusDot active" : "liveStatusDot"}
                aria-hidden="true"
              />
              <h1 className="sectionTitle">Live Trade Feed</h1>
            </div>
            <p className="sectionSubtitle">Real-time wallet activity</p>
          </div>

          <div className="liveTradeList">
            {trades.length === 0 ? (
              <p className="emptyFeedText">
                No trades detected yet. Prowl is watching{" "}
                {formatWatchedAddress(watchedWalletAddress)}.
              </p>
            ) : (
              trades.map((trade) => (
                <article className="liveTradeEntry" key={trade.id}>
                  <div>
                    <p className="tradeToken">{trade.token}</p>
                    <p className="tradeDate">{formatTime(trade.timestamp)}</p>
                  </div>
                  <p
                    className={
                      trade.pnlSol > 0
                        ? "tradeAmount financialPositive"
                        : "tradeAmount financialNegative"
                    }
                  >
                    {trade.amountSol.toFixed(4)} SOL
                  </p>
                  <span
                    className={
                      trade.side === "BUY" ? "tradeBadge buy" : "tradeBadge sell"
                    }
                  >
                    {trade.side}
                  </span>
                </article>
              ))
            )}
          </div>

          <section className="warningsPanel" aria-label="Owl warnings">
            <div className="sectionHeader">
              <h2 className="sectionTitle">Owl Warnings</h2>
              <p className="sectionSubtitle">Last 3 alerts</p>
            </div>

            <div className="warningList">
              {warnings.length === 0 ? (
                <p className="emptyFeedText">No warnings yet.</p>
              ) : (
                warnings.map((warning) => (
                  <article className="warningItem" key={warning.id}>
                    <p>{warning.message}</p>
                    <time>{formatTime(warning.timestamp)}</time>
                  </article>
                ))
              )}
            </div>
          </section>
        </section>
      </section>
    </main>
  );
}
