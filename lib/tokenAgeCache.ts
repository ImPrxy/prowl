import { getSupabaseAdminClient } from "./supabaseAdmin";
import type { TokenAgeFetcher } from "./modeClassifier";

const READ_CHUNK_SIZE = 200;
const WRITE_CHUNK_SIZE = 500;

export type CacheLookup = {
  cache: Map<string, number | null>;
  hits: number;
  misses: number;
};

export async function readCachedFirstSeen(
  mints: string[]
): Promise<Map<string, number | null>> {
  const cache = new Map<string, number | null>();
  if (mints.length === 0) return cache;

  const unique = Array.from(new Set(mints));
  const supabase = getSupabaseAdminClient();

  for (let i = 0; i < unique.length; i += READ_CHUNK_SIZE) {
    const batch = unique.slice(i, i + READ_CHUNK_SIZE);
    const { data, error } = await supabase
      .from("token_first_seen")
      .select("mint, first_seen_ts")
      .in("mint", batch);

    if (error) {
      console.warn(
        `[tokenAgeCache] read failed for batch ${i}/${unique.length}:`,
        error.message
      );
      continue;
    }

    for (const row of data ?? []) {
      const value =
        row.first_seen_ts === null || row.first_seen_ts === undefined
          ? null
          : Number(row.first_seen_ts);
      cache.set(row.mint as string, value);
    }
  }

  return cache;
}

export async function writeCachedFirstSeen(
  entries: Map<string, number | null>
): Promise<void> {
  if (entries.size === 0) return;

  const rows = Array.from(entries.entries()).map(([mint, first_seen_ts]) => ({
    mint,
    first_seen_ts,
    resolved_at: new Date().toISOString(),
    source: "helius"
  }));

  const supabase = getSupabaseAdminClient();

  for (let i = 0; i < rows.length; i += WRITE_CHUNK_SIZE) {
    const batch = rows.slice(i, i + WRITE_CHUNK_SIZE);
    const { error } = await supabase
      .from("token_first_seen")
      .upsert(batch, { onConflict: "mint" });

    if (error) {
      console.warn(
        `[tokenAgeCache] write failed for batch ${i}/${rows.length}:`,
        error.message
      );
    }
  }
}

/**
 * Wraps a TokenAgeFetcher with an in-memory cache. Cache hits return
 * immediately without invoking the underlying fetcher. Cache misses are
 * forwarded to the inner fetcher and recorded into `newlyResolved` so the
 * caller can persist them afterwards.
 */
export function wrapWithCache(
  inner: TokenAgeFetcher,
  cache: Map<string, number | null>,
  newlyResolved: Map<string, number | null>,
  metrics: { hits: number; misses: number }
): TokenAgeFetcher {
  return async (mint: string) => {
    if (cache.has(mint)) {
      metrics.hits += 1;
      return cache.get(mint) ?? null;
    }
    metrics.misses += 1;
    const result = await inner(mint);
    newlyResolved.set(mint, result);
    return result;
  };
}
