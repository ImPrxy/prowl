import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let supabaseInstance: SupabaseClient | null = null;
let supabaseAdminInstance: SupabaseClient | null = null;

function getSupabaseUrl() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

  if (!supabaseUrl) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL.");
  }

  return supabaseUrl;
}

export const getSupabase = () => {
  if (!supabaseInstance) {
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!supabaseAnonKey) {
      throw new Error("Missing NEXT_PUBLIC_SUPABASE_ANON_KEY.");
    }

    supabaseInstance = createClient(getSupabaseUrl(), supabaseAnonKey);
  }

  return supabaseInstance;
};

export const supabase = getSupabase();

/** Server-side client (service role when available). Separate singleton from anon client. */
export function getSupabaseAdmin() {
  if (!supabaseAdminInstance) {
    const supabaseKey =
      process.env.SUPABASE_SERVICE_ROLE_KEY ??
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!supabaseKey) {
      throw new Error("Missing Supabase credentials.");
    }

    supabaseAdminInstance = createClient(getSupabaseUrl(), supabaseKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      }
    });
  }

  return supabaseAdminInstance;
}
