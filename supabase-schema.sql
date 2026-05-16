create table if not exists public.users (
  wallet_address text primary key,
  nickname text,
  created_at timestamp with time zone default now()
);

create table if not exists public.live_trades (
  signature text primary key,
  wallet_address text not null,
  mint_address text,
  token_symbol text,
  sol_amount numeric not null,
  trade_type text not null,
  timestamp timestamp with time zone not null
);

alter table public.live_trades
  add column if not exists mint_address text;
