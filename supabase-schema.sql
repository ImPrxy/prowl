create table if not exists public.users (
  wallet_address text primary key,
  nickname text,
  has_completed_onboarding boolean default false,
  trader_style text,
  created_at timestamp with time zone default now()
);

create table if not exists public.live_trades (
  signature text primary key,
  wallet_address text not null,
  token_symbol text,
  sol_amount numeric not null,
  trade_type text not null,
  timestamp timestamp with time zone not null
);
