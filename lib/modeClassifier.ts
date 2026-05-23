import type { PairableTrade, PairedTradeFields } from "./positionPairing";

export const DEGEN_MODE = "degen";
export const CONVICTION_MODE = "conviction";
export const AMBIGUOUS_MODE = "ambiguous";

export const ARCHETYPE_DEGEN = "degen";
export const ARCHETYPE_CONVICTION = "conviction";
export const ARCHETYPE_HYBRID = "hybrid";

export type TradeMode = "degen" | "conviction" | "ambiguous";
export type ArchetypeLabel = "degen" | "conviction" | "hybrid";

export type ClassifiableTrade = PairableTrade & PairedTradeFields;

export type ClassifiedTrade<T> = T & {
  mode: TradeMode;
  token_age_at_buy_seconds: number | null;
};

export type ModeClassifierOptions = {
  degenMaxTokenAgeSec?: number;
  convictionMinTokenAgeSec?: number;
  statedArchetype?: ArchetypeLabel | null;
};

export type TokenAgeFetcher = (mint: string) => Promise<number | null>;

const DEFAULT_DEGEN_MAX = 24 * 60 * 60;
const DEFAULT_CONVICTION_MIN = 7 * 24 * 60 * 60;
const DEFAULT_HELIUS_MAX_PAGES = 5;
const DEFAULT_HELIUS_BATCH_SIZE = 10;
const HELIUS_RPC_HOST = "https://mainnet.helius-rpc.com";

export function classifyMode(
  tokenAgeSec: number | null,
  options: ModeClassifierOptions = {}
): TradeMode {
  const {
    degenMaxTokenAgeSec = DEFAULT_DEGEN_MAX,
    convictionMinTokenAgeSec = DEFAULT_CONVICTION_MIN,
    statedArchetype = null
  } = options;

  if (tokenAgeSec === null) {
    if (statedArchetype === ARCHETYPE_DEGEN) return DEGEN_MODE;
    if (statedArchetype === ARCHETYPE_CONVICTION) return CONVICTION_MODE;
    return AMBIGUOUS_MODE;
  }

  if (tokenAgeSec < degenMaxTokenAgeSec) return DEGEN_MODE;
  if (tokenAgeSec >= convictionMinTokenAgeSec) return CONVICTION_MODE;

  if (statedArchetype === ARCHETYPE_DEGEN) return DEGEN_MODE;
  if (statedArchetype === ARCHETYPE_CONVICTION) return CONVICTION_MODE;
  return AMBIGUOUS_MODE;
}

type HeliusSignatureEntry = {
  signature: string;
  blockTime: number | null;
};

async function fetchMintFirstSeen(
  mint: string,
  apiKey: string,
  maxPages: number
): Promise<number | null> {
  const url = `${HELIUS_RPC_HOST}/?api-key=${encodeURIComponent(apiKey)}`;
  let oldestTime: number | null = null;
  let before: string | undefined = undefined;
  let pageCount = 0;

  while (pageCount < maxPages) {
    const params: [string, { limit: number; before?: string }] = [
      mint,
      { limit: 1000 }
    ];
    if (before) {
      params[1].before = before;
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: `mint-first-seen-${mint}`,
          method: "getSignaturesForAddress",
          params
        })
      });
    } catch (err) {
      console.warn(
        `[modeClassifier] Helius signatures fetch threw for ${mint}:`,
        err
      );
      break;
    }

    if (!response.ok) {
      console.warn(
        `[modeClassifier] Helius signatures returned ${response.status} for ${mint}`
      );
      break;
    }

    const data = (await response.json()) as {
      result?: HeliusSignatureEntry[];
      error?: { message?: string };
    };

    if (data.error) {
      console.warn(
        `[modeClassifier] Helius error for ${mint}:`,
        data.error.message
      );
      break;
    }

    const sigs = data.result ?? [];
    if (sigs.length === 0) break;

    const lastSig = sigs[sigs.length - 1];
    if (lastSig.blockTime !== null && lastSig.blockTime !== undefined) {
      oldestTime = lastSig.blockTime;
    }

    if (sigs.length < 1000) break;

    before = lastSig.signature;
    pageCount += 1;
  }

  return oldestTime;
}

export function makeHeliusTokenAgeFetcher(
  apiKey: string,
  options: { maxPages?: number } = {}
): TokenAgeFetcher {
  const maxPages = options.maxPages ?? DEFAULT_HELIUS_MAX_PAGES;
  return (mint: string) => fetchMintFirstSeen(mint, apiKey, maxPages);
}

async function resolveInBatches<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  batchSize: number
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    const batchResults = await Promise.all(batch.map(fn));
    for (let j = 0; j < batchResults.length; j += 1) {
      results[i + j] = batchResults[j];
    }
  }
  return results;
}

export type ClassifyTradesOptions = ModeClassifierOptions & {
  concurrency?: number;
};

export async function classifyTrades<T extends ClassifiableTrade>(
  trades: T[],
  getTokenAge: TokenAgeFetcher,
  options: ClassifyTradesOptions = {}
): Promise<ClassifiedTrade<T>[]> {
  const { concurrency = DEFAULT_HELIUS_BATCH_SIZE, ...modeOptions } = options;

  const uniqueMints = Array.from(
    new Set(trades.filter((t) => t.side === "BUY").map((t) => t.token_mint))
  );

  const firstSeenResults = await resolveInBatches(
    uniqueMints,
    getTokenAge,
    concurrency
  );

  const firstSeenByMint = new Map<string, number | null>();
  uniqueMints.forEach((mint, i) => {
    firstSeenByMint.set(mint, firstSeenResults[i] ?? null);
  });

  const firstBuyTsByPosition = new Map<string, number>();
  for (const t of trades) {
    if (t.side !== "BUY") continue;
    const existing = firstBuyTsByPosition.get(t.position_id);
    if (existing === undefined || t.ts < existing) {
      firstBuyTsByPosition.set(t.position_id, t.ts);
    }
  }

  const modeByPosition = new Map<string, TradeMode>();
  for (const [positionId, firstBuyTs] of firstBuyTsByPosition) {
    const positionRow = trades.find(
      (t) => t.position_id === positionId && t.side === "BUY"
    );
    if (!positionRow) continue;
    const firstSeen = firstSeenByMint.get(positionRow.token_mint);
    const ageSec =
      firstSeen !== null && firstSeen !== undefined
        ? firstBuyTs - firstSeen
        : null;
    modeByPosition.set(positionId, classifyMode(ageSec, modeOptions));
  }

  return trades.map((t) => {
    const mode = modeByPosition.get(t.position_id) ?? AMBIGUOUS_MODE;
    let tokenAgeAtBuy: number | null = null;
    if (t.side === "BUY") {
      const firstSeen = firstSeenByMint.get(t.token_mint);
      if (firstSeen !== null && firstSeen !== undefined) {
        tokenAgeAtBuy = Math.max(0, Math.floor(t.ts - firstSeen));
      }
    }
    return {
      ...t,
      mode,
      token_age_at_buy_seconds: tokenAgeAtBuy
    };
  });
}

export function inferArchetype(
  classified: ClassifiedTrade<ClassifiableTrade>[]
): {
  archetype: ArchetypeLabel | null;
  confidence: number;
  pct_degen: number;
  pct_conviction: number;
} {
  const seenPositions = new Set<string>();
  let degen = 0;
  let conviction = 0;
  let ambiguous = 0;

  for (const t of classified) {
    // position_closed must be checked BEFORE the seen-set is touched.
    // Otherwise the first (non-closing) row of a closed position gets dedup'd in
    // and skipped, and the actual closing row is then ignored as "already seen".
    if (!t.position_closed) continue;
    if (seenPositions.has(t.position_id)) continue;
    seenPositions.add(t.position_id);
    if (t.mode === DEGEN_MODE) degen += 1;
    else if (t.mode === CONVICTION_MODE) conviction += 1;
    else ambiguous += 1;
  }

  const total = degen + conviction + ambiguous;
  if (total === 0) {
    return { archetype: null, confidence: 0, pct_degen: 0, pct_conviction: 0 };
  }

  const pct_degen = degen / total;
  const pct_conviction = conviction / total;

  if (pct_degen >= 0.6) {
    return {
      archetype: ARCHETYPE_DEGEN,
      confidence: pct_degen,
      pct_degen,
      pct_conviction
    };
  }
  if (pct_conviction >= 0.6) {
    return {
      archetype: ARCHETYPE_CONVICTION,
      confidence: pct_conviction,
      pct_degen,
      pct_conviction
    };
  }
  return {
    archetype: ARCHETYPE_HYBRID,
    confidence: Math.max(pct_degen, pct_conviction),
    pct_degen,
    pct_conviction
  };
}
