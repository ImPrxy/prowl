const CIELO_BASE_URL = "https://feed-api.cielo.finance/api/v1";

export type CieloTimeframe = "1d" | "7d" | "30d" | "max";

export type CieloTotalStats = {
  wallet: string;
  realized_pnl_usd: number;
  realized_roi_percentage: number;
  tokens_traded: number;
  unrealized_pnl_usd: number;
  unrealized_roi_percentage: number;
  winrate: number;
  average_holding_time: number;
  average_holding_time_seconds: number;
  median_holding_time_seconds: number;
  combined_pnl_usd: number;
  combined_roi_percentage: number;
  total_buy_usd: number;
  total_sell_usd: number;
};

export type CieloRoiDistribution = {
  roi_above_500: number;
  roi_200_to_500: number;
  roi_50_to_200: number;
  roi_0_to_50: number;
  roi_neg50_to_0: number;
  roi_below_neg50: number;
};

export type CieloHoldingDistribution = {
  hold_0_3_min: number;
  hold_3_20_min: number;
  hold_20_60_min: number;
  hold_1_6_hours: number;
  hold_6_24_hours: number;
  hold_gt_24_hours: number;
  total_tokens: number;
};

export type CieloTradingStats = {
  pnl: number;
  winrate: number;
  swaps_count: number;
  buy_count: number;
  sell_count: number;
  roi_distribution: CieloRoiDistribution;
  total_buy_amount_usd: number;
  total_sell_amount_usd: number;
  average_buy_amount_usd: number;
  average_sell_amount_usd: number;
  average_holding_time_sec: number;
  consecutive_trading_days: number;
  holding_distribution: CieloHoldingDistribution;
};

export type CieloFeedItem = {
  wallet: string;
  tx_hash: string;
  tx_type: string;
  chain: string;
  index: number;
  timestamp: number;
  block: number;
  dex: string;
  from: string;
  to: string;
  token0_address: string;
  token0_amount: number;
  token0_amount_usd: number;
  token0_price_usd: number;
  token0_name: string;
  token0_symbol: string;
  token0_icon_link: string;
  token1_address: string;
  token1_amount: number;
  token1_amount_usd: number;
  token1_price_usd: number;
  token1_name: string;
  token1_symbol: string;
  token1_icon_link: string;
  first_interaction: boolean;
  is_sell: boolean;
  platform?: string;
  platform_uri?: string;
  platform_ui?: string;
};

export type CieloPnlToken = {
  token_address?: string;
  token_symbol?: string;
  token_name?: string;
  num_swaps?: number;
  total_pnl_usd?: number;
  [key: string]: unknown;
};

export class CieloApiError extends Error {
  status: number;
  cieloMessage: string;
  url: string;

  constructor(status: number, cieloMessage: string, url: string) {
    super(`Cielo API error (${status}): ${cieloMessage} — ${url}`);
    this.name = "CieloApiError";
    this.status = status;
    this.cieloMessage = cieloMessage;
    this.url = url;
  }
}

function getApiKey(): string {
  const apiKey = process.env.CIELO_API_KEY;
  if (!apiKey) {
    throw new Error("Missing CIELO_API_KEY environment variable");
  }
  return apiKey;
}

async function cieloFetch<T>(url: URL): Promise<T> {
  const response = await fetch(url.toString(), {
    headers: {
      "X-API-KEY": getApiKey(),
      accept: "application/json"
    }
  });

  const text = await response.text();

  if (!response.ok) {
    throw new CieloApiError(
      response.status,
      text || response.statusText,
      url.toString()
    );
  }

  if (!text) {
    throw new CieloApiError(
      response.status,
      "Empty response body from Cielo (likely unsupported endpoint on current plan)",
      url.toString()
    );
  }

  let json: { status?: string; message?: string; data?: unknown };
  try {
    json = JSON.parse(text);
  } catch {
    throw new CieloApiError(
      response.status,
      `Invalid JSON response: ${text.slice(0, 200)}`,
      url.toString()
    );
  }

  if (json.status && json.status !== "ok") {
    throw new CieloApiError(
      response.status,
      json.message ?? "Cielo returned non-ok status",
      url.toString()
    );
  }

  return (json.data ?? json) as T;
}

export async function getTotalStats(
  wallet: string,
  timeframe: CieloTimeframe = "30d"
): Promise<CieloTotalStats> {
  const url = new URL(
    `${CIELO_BASE_URL}/${encodeURIComponent(wallet)}/pnl/total-stats`
  );
  url.searchParams.set("timeframe", timeframe);
  return cieloFetch<CieloTotalStats>(url);
}

export async function getTradingStats(
  wallet: string,
  days: CieloTimeframe = "30d"
): Promise<CieloTradingStats> {
  const url = new URL(
    `${CIELO_BASE_URL}/${encodeURIComponent(wallet)}/trading-stats`
  );
  url.searchParams.set("days", days);
  return cieloFetch<CieloTradingStats>(url);
}

type CieloPnlTokensPage = {
  items?: CieloPnlToken[];
  paging?: {
    has_next_page?: boolean;
    next_object?: string | null;
  };
};

export async function getPnlTokens(
  wallet: string,
  timeframe: CieloTimeframe = "30d",
  maxPages = 20
): Promise<CieloPnlToken[]> {
  const all: CieloPnlToken[] = [];
  let cursor: string | null = null;
  let pageCount = 0;

  while (pageCount < maxPages) {
    const url = new URL(
      `${CIELO_BASE_URL}/${encodeURIComponent(wallet)}/pnl/tokens`
    );
    url.searchParams.set("timeframe", timeframe);
    if (cursor) {
      url.searchParams.set("next_object", cursor);
    }

    const page = await cieloFetch<CieloPnlTokensPage>(url);
    const items = Array.isArray(page?.items) ? page.items : [];
    all.push(...items);
    pageCount += 1;

    if (!page?.paging?.has_next_page || !page.paging.next_object) {
      break;
    }
    cursor = page.paging.next_object;
  }

  if (pageCount >= maxPages) {
    console.warn(
      `[cielo] getPnlTokens hit maxPages=${maxPages} for wallet ${wallet}; results may be truncated`
    );
  }

  return all;
}

export type CieloFeedOptions = {
  chains?: string;
  txTypes?: string;
  fromTimestamp?: number;
  toTimestamp?: number;
  limit?: number;
  maxPages?: number;
};

type CieloFeedPage = {
  items?: CieloFeedItem[];
  paging?: {
    has_next_page?: boolean;
    next_cursor?: string | null;
  };
};

export async function getFeed(
  wallet: string,
  options: CieloFeedOptions = {}
): Promise<CieloFeedItem[]> {
  const {
    chains = "solana",
    txTypes = "swap",
    fromTimestamp,
    toTimestamp,
    limit = 100,
    maxPages = 20
  } = options;

  const all: CieloFeedItem[] = [];
  let cursor: string | null = null;
  let pageCount = 0;

  while (pageCount < maxPages) {
    const url = new URL(`${CIELO_BASE_URL}/feed`);
    url.searchParams.set("wallet", wallet);
    url.searchParams.set("chains", chains);
    url.searchParams.set("txTypes", txTypes);
    url.searchParams.set("limit", String(limit));
    if (fromTimestamp !== undefined) {
      url.searchParams.set("fromTimestamp", String(fromTimestamp));
    }
    if (toTimestamp !== undefined) {
      url.searchParams.set("toTimestamp", String(toTimestamp));
    }
    if (cursor) {
      url.searchParams.set("startFrom", cursor);
    }

    const page = await cieloFetch<CieloFeedPage>(url);
    const items = Array.isArray(page?.items) ? page.items : [];
    all.push(...items);
    pageCount += 1;

    if (!page?.paging?.has_next_page || !page.paging.next_cursor) {
      break;
    }
    cursor = page.paging.next_cursor;
  }

  if (pageCount >= maxPages) {
    console.warn(
      `[cielo] getFeed hit maxPages=${maxPages} for wallet ${wallet}; older trades may be truncated`
    );
  }

  return all;
}
