# Project Companion

Next.js app for Prowl wallet analytics and live trading assistant.

## Vercel environment variables

Set these in Vercel Project Settings > Environment Variables:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` recommended for server-side webhook inserts
- `HELIUS_API_KEY`
- `CIELO_API_KEY`

The `NEXT_PUBLIC_` Supabase values are intentionally available to browser code.  
The Helius, Cielo, and Supabase service role keys are only read from server-side  
API routes.



test