"use client";

import { Check, Pencil } from "lucide-react";
import { useEffect, useState } from "react";
import { ProwlNavbar } from "../prowl-navbar";
import { createSupabaseClient } from "../supabase-client";
import { useWalletProfile } from "../wallet-profile-context";

type TradeEntry = {
  id: string;
  token: string;
  amountSol: number;
  pnlSol: number;
  side: "BUY" | "SELL";
  timestamp: Date;
};

type LiveTradeRow = {
  id?: number | string;
  signature: string;
  sol_amount: number | string | null;
  timestamp: string;
  token_symbol?: string | null;
  trade_type?: string | null;
  wallet_address: string;
};

type OwlWarning = {
  id: string;
  message: string;
  timestamp: Date;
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

function getTradeToken(row: LiveTradeRow) {
  const tokenSymbol = row.token_symbol?.trim();

  if (tokenSymbol && tokenSymbol.toLowerCase() !== "unknown token") {
    return tokenSymbol;
  }

  return row.signature.slice(0, 8);
}

function getTradeSide(row: LiveTradeRow): "BUY" | "SELL" {
  return row.trade_type?.trim().toUpperCase() === "SELL" ? "SELL" : "BUY";
}

function getTradeAmount(row: LiveTradeRow) {
  const amount = Number(row.sol_amount);

  return Number.isFinite(amount) ? amount : 0;
}

function parseLiveTrade(row: LiveTradeRow): TradeEntry {
  const side = getTradeSide(row);
  const amountSol = getTradeAmount(row);

  return {
    id: String(row.id ?? row.signature),
    token: getTradeToken(row),
    amountSol,
    pnlSol: side === "SELL" ? amountSol : -amountSol,
    side,
    timestamp: new Date(row.timestamp)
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
  const [sessionStartedAt, setSessionStartedAt] = useState(() => new Date());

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
      setSessionStartedAt(new Date());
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
    setSessionStartedAt(new Date());
  };

  const resetToConnectedWallet = () => {
    if (!walletAddress) {
      return;
    }

    setWatchedWalletAddress(walletAddress);
    setWalletDraft(walletAddress);
    setIsEditingWallet(false);
    setSessionStartedAt(new Date());
  };

  const restartSession = () => {
    setTrades([]);
    setSessionStartedAt(new Date());
  };

  useEffect(() => {
    const walletToQuery = watchedWalletAddress.trim();
    setTrades([]);

    if (!walletToQuery) {
      setIsPollingActive(false);
      return;
    }

    const supabase = createSupabaseClient();

    const pollLiveTrades = async () => {
      try {
        setIsPollingActive(true);
        console.log("POLLING live_trades for wallet:", walletToQuery);

        const { data, error } = await supabase
          .from("live_trades")
          .select(
            "id,wallet_address,token_symbol,sol_amount,trade_type,timestamp,signature"
          )
          .eq("wallet_address", walletToQuery)
          .order("timestamp", { ascending: false })
          .limit(50);

        if (error) {
          console.error("SUPABASE ERROR:", error);
          return;
        }

        const currentSessionTrades = ((data ?? []) as LiveTradeRow[])
          .map(parseLiveTrade)
          .filter((trade) => trade.timestamp >= sessionStartedAt);

        setTrades(currentSessionTrades);
      } catch (pollError) {
        console.error("SUPABASE ERROR:", pollError);
        setIsPollingActive(false);
      }
    };

    pollLiveTrades();
    const intervalId = window.setInterval(pollLiveTrades, 3_000);

    return () => {
      setIsPollingActive(false);
      window.clearInterval(intervalId);
    };
  }, [sessionStartedAt, watchedWalletAddress]);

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

          <button
            className="restartSessionButton"
            onClick={restartSession}
            type="button"
          >
            Restart Session
          </button>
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
