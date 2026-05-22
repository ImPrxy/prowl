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
