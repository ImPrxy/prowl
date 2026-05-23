"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import { ProwlNavbar } from "../prowl-navbar";
import { supabase } from "@/lib/supabaseClient";
import { useWalletProfile } from "../wallet-profile-context";

type CleanTrade = {
  signature: string;
  timestamp: number | null;
  type: string;
  tokenSymbol: string | null;
  nativeSolAmount: number;
};

type PnlStats = {
  realized_pnl_usd?: unknown;
  winrate?: unknown;
  tokens_traded?: unknown;
  average_holding_time?: unknown;
  biggest_win?: unknown;
  biggest_win_usd?: unknown;
  biggest_loss?: unknown;
  biggest_loss_usd?: unknown;
};

type JsonRecord = Record<string, unknown>;
type TimeFilter = "1D" | "1W" | "1M" | "ALL";
type ChartPoint = {
  label: TimeFilter;
  pnl: number;
  winrate: number;
};

const TIME_FILTERS: TimeFilter[] = ["1D", "1W", "1M", "ALL"];
const TIME_FILTER_PERIODS: Record<TimeFilter, string> = {
  "1D": "1d",
  "1W": "1w",
  "1M": "1m",
  ALL: "all"
};
const TIME_FILTER_DAYS: Partial<Record<TimeFilter, number>> = {
  "1D": 1,
  "1W": 7,
  "1M": 30
};
const CHART_TIMEFRAMES = TIME_FILTERS.map((label) => ({
  label,
  period: TIME_FILTER_PERIODS[label]
}));
function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null;
}

function unwrapPnlStats(value: unknown): PnlStats {
  if (!isRecord(value)) {
    return {};
  }

  if (isRecord(value.data)) {
    return value.data;
  }

  return value;
}

function formatTradeDate(timestamp: number | null) {
  if (!timestamp) {
    return "Unknown date";
  }

  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(timestamp * 1000));
}

function getNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function getFinancialColorClass(value: number | null | undefined) {
  if (value === null || value === undefined || value === 0) {
    return "financialNeutral";
  }

  return value > 0 ? "financialPositive" : "financialNegative";
}

function getFinancialCssVariable(value: number | null | undefined) {
  if (value === null || value === undefined || value === 0) {
    return "var(--text-muted)";
  }

  return value > 0 ? "var(--financial-positive)" : "var(--financial-negative)";
}

function formatRelativeTime(iso: string | null | undefined) {
  if (!iso) {
    return "Never";
  }

  const diffMs = Date.now() - new Date(iso).getTime();
  if (diffMs < 0) {
    return "just now";
  }

  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) {
    return "just now";
  }

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin} minute${diffMin === 1 ? "" : "s"} ago`;
  }

  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return `${diffHr} hour${diffHr === 1 ? "" : "s"} ago`;
  }

  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} day${diffDay === 1 ? "" : "s"} ago`;
}

function formatUsd(value: unknown) {
  const amount = getNumber(value);

  if (amount === null) {
    return "--";
  }

  return new Intl.NumberFormat("en", {
    currency: "USD",
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
    style: "currency"
  }).format(amount);
}

function formatOptionalUsd(value: unknown) {
  const amount = getNumber(value);

  if (amount === null || amount === 0) {
    return "—";
  }

  return new Intl.NumberFormat("en", {
    currency: "USD",
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
    style: "currency"
  }).format(amount);
}

function getFirstValue(...values: unknown[]) {
  return values.find((value) => value !== undefined && value !== null) ?? null;
}

function formatPercent(value: unknown) {
  const rate = getNumber(value);

  if (rate === null) {
    return "--";
  }

  const normalizedRate = Math.abs(rate) <= 1 ? rate * 100 : rate;

  return `${normalizedRate.toLocaleString("en", {
    maximumFractionDigits: 1,
    minimumFractionDigits: 0
  })}%`;
}

function getWinratePercent(value: unknown) {
  const rate = getNumber(value);

  if (rate === null) {
    return 0;
  }

  return Math.abs(rate) <= 1 ? rate * 100 : rate;
}

function getWinrateColorClass(value: unknown) {
  const winrate = getWinratePercent(value);

  return getFinancialColorClass(winrate - 50);
}

function formatInteger(value: unknown) {
  const count = getNumber(value);

  if (count === null) {
    return "--";
  }

  return Math.round(count).toLocaleString("en");
}

function formatHoldTime(value: unknown) {
  if (typeof value === "string" && value.trim()) {
    const normalizedValue = value.trim().toLowerCase();

    return normalizedValue === "0" ||
      normalizedValue === "0m" ||
      normalizedValue === "0s"
      ? "—"
      : value;
  }

  const seconds = getNumber(value);

  if (seconds === null || seconds === 0) {
    return "—";
  }

  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);

  if (days > 0) {
    return `${days}d ${hours}h`;
  }

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }

  return `${minutes}m`;
}

function formatSolAmount(amount: number) {
  return `${amount.toLocaleString("en", {
    maximumFractionDigits: 6,
    minimumFractionDigits: 0
  })} SOL`;
}

function getTradeSide(index: number) {
  return index % 2 === 0 ? "BUY" : "SELL";
}

function isTradeInFilterWindow(trade: CleanTrade, filter: TimeFilter) {
  const days = TIME_FILTER_DAYS[filter];

  if (!days) {
    return true;
  }

  if (!trade.timestamp) {
    return false;
  }

  const cutoffTimestamp = Math.floor(Date.now() / 1000) - days * 86_400;

  return trade.timestamp >= cutoffTimestamp;
}

function ResetOnboardingButton({ walletAddress }: { walletAddress?: string }) {
  const router = useRouter();
  const showResetOnboardingButton = process.env.NODE_ENV === "development";

  const resetOnboarding = async () => {
    if (!walletAddress) {
      return;
    }

    const { error: resetError } = await supabase
      .from("users")
      .update({
        has_completed_onboarding: false,
        trader_style: null
      })
      .eq("wallet_address", walletAddress);

    if (resetError) {
      console.error("RESET ONBOARDING ERROR:", resetError);
      return;
    }

    router.push("/");
  };

  if (!showResetOnboardingButton) {
    return null;
  }

  return (
    <button
      className="resetOnboardingButton"
      disabled={!walletAddress}
      onClick={resetOnboarding}
      type="button"
    >
      Reset onboarding
    </button>
  );
}

export default function Dashboard() {
  const { nickname, walletAddress } = useWalletProfile();
  const [trades, setTrades] = useState<CleanTrade[]>([]);
  const [pnlStats, setPnlStats] = useState<PnlStats>({});
  const [chartData, setChartData] = useState<ChartPoint[]>([]);
  const [isLoading, setIsLoading] = useState(Boolean(walletAddress));
  const [isStatsLoading, setIsStatsLoading] = useState(Boolean(walletAddress));
  const [error, setError] = useState<string>();
  const [selectedFilter, setSelectedFilter] = useState<TimeFilter>("1W");
  const [showAllTrades, setShowAllTrades] = useState(false);
  const [baselineComputedAt, setBaselineComputedAt] = useState<string | null>(
    null
  );
  const [isBaselineRefreshing, setIsBaselineRefreshing] = useState(false);
  const [baselineRefreshError, setBaselineRefreshError] = useState<string>();
  const [relativeTimeTick, setRelativeTimeTick] = useState(0);

  const walletPrefix = useMemo(
    () => (walletAddress ? `${walletAddress.slice(0, 4)}...` : undefined),
    [walletAddress]
  );
  const greetingName = nickname?.trim() || walletAddress?.slice(0, 4) || "there";
  const filteredTrades = useMemo(
    () =>
      trades.filter((trade) => isTradeInFilterWindow(trade, selectedFilter)),
    [selectedFilter, trades]
  );
  const visibleTrades = showAllTrades
    ? filteredTrades
    : filteredTrades.slice(0, 5);
  const currentPnlValue = getNumber(pnlStats.realized_pnl_usd) ?? 0;
  const pnlChartToneClass = getFinancialColorClass(currentPnlValue);
  const pnlChartColor = getFinancialCssVariable(currentPnlValue);
  const baselineUpdatedLabel = useMemo(
    () => formatRelativeTime(baselineComputedAt),
    [baselineComputedAt, relativeTimeTick]
  );

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      setRelativeTimeTick((tick) => tick + 1);
    }, 60_000);

    return () => window.clearInterval(intervalId);
  }, []);

  useEffect(() => {
    if (!walletAddress) {
      setBaselineComputedAt(null);
      return;
    }

    const controller = new AbortController();
    const params = new URLSearchParams({
      wallet: walletAddress,
      timeframe: "30d"
    });

    fetch(`/api/wallet/baseline?${params.toString()}`, {
      signal: controller.signal
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data?.error ?? "Failed to load baseline metadata.");
        }
        setBaselineComputedAt(
          typeof data.computed_at === "string" ? data.computed_at : null
        );
      })
      .catch((fetchError) => {
        if (fetchError instanceof DOMException && fetchError.name === "AbortError") {
          return;
        }
        console.error("Failed to load baseline metadata:", fetchError);
      });

    return () => controller.abort();
  }, [walletAddress]);

  const refreshBaseline = async () => {
    if (!walletAddress || isBaselineRefreshing) {
      return;
    }

    setIsBaselineRefreshing(true);
    setBaselineRefreshError(undefined);

    try {
      const params = new URLSearchParams({ wallet: walletAddress });
      const response = await fetch(
        `/api/wallet/baseline/refresh?${params.toString()}`,
        { method: "POST" }
      );
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data?.error ?? "Failed to refresh baseline.");
      }

      setBaselineComputedAt(
        typeof data.computed_at === "string"
          ? data.computed_at
          : new Date().toISOString()
      );
    } catch (refreshError) {
      setBaselineRefreshError(
        refreshError instanceof Error
          ? refreshError.message
          : "Failed to refresh baseline."
      );
    } finally {
      setIsBaselineRefreshing(false);
    }
  };

  useEffect(() => {
    if (!walletAddress) {
      setIsLoading(false);
      return;
    }

    const controller = new AbortController();
    const params = new URLSearchParams({ address: walletAddress });

    setIsLoading(true);
    setError(undefined);

    fetch(`/api/wallet/analysis?${params.toString()}`, {
      signal: controller.signal
    })
      .then(async (analysisResponse) => {
        const analysisData = await analysisResponse.json();

        if (!analysisResponse.ok) {
          throw new Error(
            analysisData?.error ?? "Failed to analyse wallet trades."
          );
        }

        setTrades(analysisData);
      })
      .catch((fetchError) => {
        if (fetchError instanceof DOMException && fetchError.name === "AbortError") {
          return;
        }

        setError(
          fetchError instanceof Error
            ? fetchError.message
            : "Failed to analyse wallet trades."
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      });

    return () => controller.abort();
  }, [walletAddress]);

  useEffect(() => {
    if (!walletAddress) {
      setIsStatsLoading(false);
      return;
    }

    const controller = new AbortController();
    const params = new URLSearchParams({ address: walletAddress });
    const period = TIME_FILTER_PERIODS[selectedFilter];

    params.set("period", period);

    setIsStatsLoading(true);

    fetch(`/api/wallet/pnl?${params.toString()}`, {
      signal: controller.signal
    })
      .then(async (pnlResponse) => {
        const pnlData = await pnlResponse.json();

        if (!pnlResponse.ok) {
          throw new Error(pnlData?.error ?? "Failed to load wallet PnL.");
        }

        setPnlStats(unwrapPnlStats(pnlData));

        const tokenPnlResponse = await fetch(
          `/api/wallet/pnl/tokens?${params.toString()}`,
          {
            signal: controller.signal
          }
        );
        const tokenPnlData = await tokenPnlResponse.json();

        console.log("Cielo token PnL response:", tokenPnlData);
      })
      .catch((fetchError) => {
        if (fetchError instanceof DOMException && fetchError.name === "AbortError") {
          return;
        }

        setError(
          fetchError instanceof Error
            ? fetchError.message
            : "Failed to load wallet PnL."
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsStatsLoading(false);
        }
      });

    return () => controller.abort();
  }, [selectedFilter, walletAddress]);

  useEffect(() => {
    if (!walletAddress) {
      setChartData([]);
      return;
    }

    const controller = new AbortController();

    Promise.all(
      CHART_TIMEFRAMES.map(async ({ label, period }) => {
        const params = new URLSearchParams({
          address: walletAddress,
          period
        });
        const response = await fetch(`/api/wallet/pnl?${params.toString()}`, {
          signal: controller.signal
        });
        const data = await response.json();

        if (!response.ok) {
          throw new Error(data?.error ?? "Failed to load chart PnL data.");
        }

        const stats = unwrapPnlStats(data);

        return {
          label,
          pnl: getNumber(stats.realized_pnl_usd) ?? 0,
          winrate: getWinratePercent(stats.winrate)
        };
      })
    )
      .then((points) => {
        setChartData(points);
      })
      .catch((chartError) => {
        if (chartError instanceof DOMException && chartError.name === "AbortError") {
          return;
        }

        console.error("Failed to load chart PnL data:", chartError);
      });

    return () => controller.abort();
  }, [walletAddress]);

  if (!walletAddress) {
    return (
      <main className="dashboard">
        <ProwlNavbar activePage="dashboard" />
        <section className="dashboardEmpty">
          <h1 className="dashboardTitle">No wallet connected</h1>
          <p className="dashboardCopy">
            Connect your Phantom wallet from the landing page to view your trade
            analysis.
          </p>
        </section>
      </main>
    );
  }

  if (isLoading) {
    return (
      <main className="dashboard loadingDashboard">
        <ProwlNavbar activePage="dashboard" />
        <div className="loadingOrb" aria-hidden="true" />
        <p className="loadingText">Prowl is analysing your trades...</p>
      </main>
    );
  }

  return (
    <main className="dashboard">
      <ProwlNavbar activePage="dashboard" />
      <section className="dashboardPanel analyticsPanel redesignedPanel">
        <header className="dashboardHeader redesignedHeader">
          <div>
            <p className="dashboardEyebrow">{walletPrefix}</p>
            <h1 className="dashboardTitle">Hey {greetingName}.</h1>
            <p className="dashboardSubtitle">
              Here's your trading breakdown.
            </p>
          </div>
          <div className="dashboardHeaderActions">
            <div className="baselineRefreshBar">
              <p className="baselineUpdatedText">
                Last updated{" "}
                <span className="baselineUpdatedTime">{baselineUpdatedLabel}</span>
              </p>
              <button
                aria-busy={isBaselineRefreshing}
                className="baselineRefreshButton"
                disabled={isBaselineRefreshing}
                onClick={refreshBaseline}
                type="button"
              >
                {isBaselineRefreshing ? "Refreshing..." : "Refresh"}
              </button>
            </div>
            <div className="timeFilter" aria-label="Time range">
              {TIME_FILTERS.map((filter) => (
                <button
                  className={
                    selectedFilter === filter
                      ? "timeFilterButton selected"
                      : "timeFilterButton"
                  }
                  key={filter}
                  onClick={() => {
                    setSelectedFilter(filter);
                    setShowAllTrades(false);
                  }}
                  type="button"
                >
                  {filter}
                </button>
              ))}
            </div>
          </div>
        </header>

        {baselineRefreshError ? (
          <p className="dashboardCopy baselineRefreshError">{baselineRefreshError}</p>
        ) : null}

        {error ? <p className="dashboardCopy">{error}</p> : null}

        {!error ? (
          <>
            <section className="statsGrid" aria-label="Wallet performance stats">
              <article
                aria-busy={isStatsLoading}
                className={isStatsLoading ? "statCard loading" : "statCard"}
              >
                <p className="statLabel">Total PnL</p>
                <p
                  className={`statValue ${getFinancialColorClass(
                    getNumber(pnlStats.realized_pnl_usd)
                  )}`}
                >
                  {formatUsd(pnlStats.realized_pnl_usd)}
                </p>
              </article>
              <article
                aria-busy={isStatsLoading}
                className={isStatsLoading ? "statCard loading" : "statCard"}
              >
                <p className="statLabel">Win Rate</p>
                <p className={`statValue ${getWinrateColorClass(pnlStats.winrate)}`}>
                  {formatPercent(pnlStats.winrate)}
                </p>
              </article>
              <article
                aria-busy={isStatsLoading}
                className={isStatsLoading ? "statCard loading" : "statCard"}
              >
                <p className="statLabel">Tokens Traded</p>
                <p className="statValue">
                  {formatInteger(pnlStats.tokens_traded)}
                </p>
              </article>
              <article
                aria-busy={isStatsLoading}
                className={isStatsLoading ? "statCard loading" : "statCard"}
              >
                <p className="statLabel">Average Hold Time</p>
                <p className="statValue">
                  {formatHoldTime(pnlStats.average_holding_time)}
                </p>
              </article>
              <article
                aria-busy={isStatsLoading}
                className={isStatsLoading ? "statCard loading" : "statCard"}
              >
                <p className="statLabel">Biggest Win</p>
                <p className="statValue financialPositive">
                  {formatOptionalUsd(
                    getFirstValue(pnlStats.biggest_win_usd, pnlStats.biggest_win)
                  )}
                </p>
              </article>
              <article
                aria-busy={isStatsLoading}
                className={isStatsLoading ? "statCard loading" : "statCard"}
              >
                <p className="statLabel">Biggest Loss</p>
                <p className="statValue financialNegative">
                  {formatOptionalUsd(
                    getFirstValue(
                      pnlStats.biggest_loss_usd,
                      pnlStats.biggest_loss
                    )
                  )}
                </p>
              </article>
            </section>

            <section className="chartsGrid" aria-label="Performance charts">
              <article className="chartCard">
                <div className="sectionHeader chartHeader">
                  <h2 className="sectionTitle">PnL Over Time</h2>
                </div>
                <div className="chartFrame">
                  <ResponsiveContainer height="100%" width="100%">
                    <AreaChart data={chartData}>
                      <defs>
                        <linearGradient id="pnlGradient" x1="0" x2="0" y1="0" y2="1">
                          <stop offset="5%" stopColor={pnlChartColor} stopOpacity={0.18} />
                          <stop offset="95%" stopColor={pnlChartColor} stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid stroke="var(--border-soft)" vertical={false} />
                      <XAxis
                        axisLine={false}
                        dataKey="label"
                        tickLine={false}
                        tick={{ fill: "var(--text-muted)", fontSize: 12 }}
                      />
                      <YAxis
                        axisLine={false}
                        domain={["auto", "auto"]}
                        tickFormatter={(value) => {
                          const amount = Number(value);

                          if (Math.abs(amount) >= 1000) {
                            return `$${(amount / 1000).toFixed(1)}k`;
                          }

                          return `$${amount.toFixed(0)}`;
                        }}
                        tickLine={false}
                        tick={{ fill: "var(--text-muted)", fontSize: 11 }}
                        width={42}
                      />
                      <Tooltip
                        contentStyle={{
                          background: "var(--surface-strong)",
                          border: "1px solid var(--border)",
                          borderRadius: "12px"
                        }}
                      />
                      <Area
                        className={`financialChartLine ${pnlChartToneClass}`}
                        dataKey="pnl"
                        fill="url(#pnlGradient)"
                        stroke={pnlChartColor}
                        strokeWidth={2}
                        type="monotone"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </article>
              <article className="chartCard">
                <div className="sectionHeader chartHeader">
                  <h2 className="sectionTitle">Win Rate Over Time</h2>
                </div>
                <div className="chartFrame">
                  <ResponsiveContainer height="100%" width="100%">
                    <AreaChart data={chartData}>
                      <defs>
                        <linearGradient id="winrateGradient" x1="0" x2="0" y1="0" y2="1">
                          <stop offset="5%" stopColor="var(--text-primary)" stopOpacity={0.14} />
                          <stop offset="95%" stopColor="var(--text-primary)" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid stroke="var(--border-soft)" vertical={false} />
                      <XAxis
                        axisLine={false}
                        dataKey="label"
                        tickLine={false}
                        tick={{ fill: "var(--text-muted)", fontSize: 12 }}
                      />
                      <YAxis
                        axisLine={false}
                        tickFormatter={(value) => `${value}%`}
                        tickLine={false}
                        tick={{ fill: "var(--text-muted)", fontSize: 11 }}
                        width={42}
                      />
                      <Tooltip
                        contentStyle={{
                          background: "var(--surface-strong)",
                          border: "1px solid var(--border)",
                          borderRadius: "12px"
                        }}
                      />
                      <Area
                        dataKey="winrate"
                        fill="url(#winrateGradient)"
                        stroke="var(--text-primary)"
                        strokeWidth={2}
                        type="monotone"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </article>
            </section>

            <section className="tradesSection compactTradesSection">
              <div className="sectionHeader">
                <h2 className="sectionTitle">Recent trades</h2>
                {filteredTrades.length > 5 ? (
                  <button
                    className="viewAllButton"
                    onClick={() => setShowAllTrades((current) => !current)}
                    type="button"
                  >
                    {showAllTrades ? "show less" : "view all"}
                  </button>
                ) : (
                  <p className="sectionSubtitle">SWAP transactions</p>
                )}
              </div>

              {filteredTrades.length === 0 ? (
                <p className="dashboardCopy">No recent SWAP transactions found.</p>
              ) : (
                <div className="tradeTable" role="table" aria-label="Recent SWAP transactions">
                  <div className="tradeTableHeader" role="row">
                    <span>Token</span>
                    <span>Date</span>
                    <span>Amount</span>
                    <span>Side</span>
                  </div>
                  {visibleTrades.map((trade, index) => {
                    const side = getTradeSide(index);
                    const signedTradeAmount =
                      side === "BUY" ? trade.nativeSolAmount : -trade.nativeSolAmount;

                    return (
                      <div className="tradeTableRow" key={trade.signature} role="row">
                        <span className="tradeToken">
                          {trade.tokenSymbol ?? "Unknown"}
                        </span>
                        <span className="tradeDate">
                          {formatTradeDate(trade.timestamp)}
                        </span>
                        <span
                          className={`tradeAmount ${getFinancialColorClass(
                            signedTradeAmount
                          )}`}
                        >
                          {formatSolAmount(trade.nativeSolAmount)}
                        </span>
                        <span className={side === "BUY" ? "tradeBadge buy" : "tradeBadge sell"}>
                          {side}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="prowlNotesCard" aria-label="Prowl Notes">
              <div className="prowlNotesHeader">
                <span className="prowlNotesIcon" aria-hidden="true">
                  🦉
                </span>
                <h2 className="sectionTitle">Prowl Notes</h2>
              </div>
              <div className="prowlNotesList">
                <p className="prowlNoteItem">
                  Prowl is studying your trading patterns. Check back soon for
                  personalised insights.
                </p>
              </div>
            </section>
          </>
        ) : null}
      </section>
      <ResetOnboardingButton walletAddress={walletAddress} />
    </main>
  );
}
