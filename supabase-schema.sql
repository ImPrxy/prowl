create table if not exists public.users (
  wallet_address text primary key,
  nickname text,
  created_at timestamp with time zone default now()
);
