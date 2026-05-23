create table if not exists public.users (
  wallet_address text primary key,
  nickname text,
  has_completed_onboarding boolean default false,
  trader_style text,
  created_at timestamp with time zone default now()
);

create table if not exists public.sessions (
  id uuid default gen_random_uuid() primary key,
  wallet_address text not null,
  started_at timestamptz default now(),
  ended_at timestamptz,
  total_pnl_sol numeric default 0,
  trade_count integer default 0,
  win_count integer default 0,
  win_rate numeric default 0,
  peak_pnl_sol numeric default 0,
  max_drawdown_sol numeric default 0,
  status text default 'active',
  last_activity_at timestamptz default now(),
  auto_summary text
);

create table if not exists public.live_trades (
  signature text primary key,
  wallet_address text not null,
  token_symbol text,
  token_mint text,
  token_amount numeric,
  sol_amount numeric not null,
  trade_type text not null,
  timestamp timestamp with time zone not null,
  session_id uuid references public.sessions(id),
  created_at timestamptz default now()
);

alter table public.live_trades
  add column if not exists session_id uuid references public.sessions(id);

alter table public.live_trades
  add column if not exists created_at timestamptz default now();

alter table public.live_trades
  add column if not exists token_mint text;

alter table public.live_trades
  add column if not exists token_amount numeric;

alter table public.live_trades replica identity full;

-- Enable Realtime publication (run in Supabase SQL editor; safe to re-run if already added):
alter publication supabase_realtime add table live_trades;
alter publication supabase_realtime add table sessions;

-- Per-trade persistent truth layer.
-- Written by both the Cielo /feed backfill (source = 'cielo_feed') and the
-- Helius live webhook (source = 'helius_webhook'). Same signature from both
-- sources collides cleanly on the PK; ingestion code handles upsert/enrichment.
create table if not exists public.wallet_trades_historical (
  signature text primary key,
  wallet_address text not null,

  ts timestamptz not null,
  block_slot bigint,
  dex text,

  token_mint text not null,
  token_symbol text,
  token_name text,
  token_amount numeric,
  token_amount_usd numeric,
  token_price_usd numeric,

  sol_amount numeric,
  sol_amount_usd numeric,
  quote_currency text,

  side text not null,
  first_interaction boolean,

  source text not null,
  ingested_at timestamptz default now(),

  position_id uuid,
  paired_signature text,
  hold_seconds integer,
  realized_pnl_sol numeric,
  realized_pnl_usd numeric,
  position_closed boolean default false,

  mode text,
  mistake_tags text[] default array[]::text[],

  session_id uuid references public.sessions(id),

  hour_of_day_utc smallint,
  day_of_week_utc smallint,

  check (side in ('BUY', 'SELL')),
  check (source in ('cielo_feed', 'helius_webhook')),
  check (mode is null or mode in ('degen', 'conviction', 'ambiguous')),
  check (quote_currency is null or quote_currency in ('SOL', 'USDC'))
);

create index if not exists idx_wth_wallet_ts
  on public.wallet_trades_historical (wallet_address, ts desc);

create index if not exists idx_wth_wallet_token_ts
  on public.wallet_trades_historical (wallet_address, token_mint, ts);

create index if not exists idx_wth_position
  on public.wallet_trades_historical (position_id)
  where position_id is not null;

create index if not exists idx_wth_session
  on public.wallet_trades_historical (session_id)
  where session_id is not null;

create index if not exists idx_wth_mistakes
  on public.wallet_trades_historical using gin (mistake_tags);

-- Cached "token first seen on chain" timestamps. Populated lazily by the
-- baseline pipeline (via Helius getSignaturesForAddress) so we never look
-- up the same mint twice across users. first_seen_ts may be null when
-- Helius has no signature data for the mint.
create table if not exists public.token_first_seen (
  mint text primary key,
  first_seen_ts bigint,
  resolved_at timestamptz not null default now(),
  source text not null default 'helius'
);

-- Per-wallet computed trader profile.
-- One row per (wallet, timeframe). Built from Cielo's /pnl/total-stats,
-- /trading-stats, and /pnl/tokens endpoints plus per-trade analysis
-- of wallet_trades_historical. Recomputed on wallet connect, nightly cron,
-- and manual refresh.
create table if not exists public.wallet_baselines (
  wallet_address text not null,
  timeframe text not null,
  computed_at timestamptz not null default now(),

  trades_count integer,
  swaps_count integer,
  buy_count integer,
  sell_count integer,

  realized_pnl_usd numeric,
  unrealized_pnl_usd numeric,
  combined_pnl_usd numeric,
  realized_roi_pct numeric,
  combined_roi_pct numeric,

  total_buy_usd numeric,
  total_sell_usd numeric,

  winrate_pct numeric,
  win_count integer,
  loss_count integer,

  avg_holding_time_sec integer,
  median_holding_time_sec integer,
  consecutive_trading_days integer,

  avg_buy_amount_usd numeric,
  avg_sell_amount_usd numeric,

  roi_distribution jsonb,
  holding_distribution jsonb,

  by_hour_utc jsonb,
  by_day_of_week jsonb,
  by_venue jsonb,
  by_size_band jsonb,

  r_multiple numeric,

  panic_sell_count integer default 0,
  panic_sell_rate_pct numeric default 0,
  paper_handed_count integer default 0,
  paper_handed_rate_pct numeric default 0,
  bagheld_count integer default 0,
  bagheld_rate_pct numeric default 0,
  revenge_count integer default 0,
  revenge_rate_pct numeric default 0,
  oversized_count integer default 0,
  oversized_loss_count integer default 0,
  oversized_loss_rate_pct numeric default 0,
  reentry_fast_count integer default 0,
  reentry_fast_rate_pct numeric default 0,
  reentry_slow_count integer default 0,
  reentry_slow_rate_pct numeric default 0,

  pct_degen_mode_trades numeric default 0,
  pct_conviction_mode_trades numeric default 0,
  inferred_archetype text,
  inferred_archetype_confidence numeric,

  primary key (wallet_address, timeframe)
);

create index if not exists idx_wallet_baselines_wallet
  on public.wallet_baselines (wallet_address);

create table if not exists public.journal_entries (
  id uuid default gen_random_uuid() primary key,
  wallet_address text not null,
  content text not null,
  created_at timestamptz default now()
);

create table if not exists public.prowl_notes (
  wallet_address text primary key,
  content text not null,
  generated_at timestamptz default now()
);
