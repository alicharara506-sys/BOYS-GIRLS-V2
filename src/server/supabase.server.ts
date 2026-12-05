import { createClient } from "@supabase/supabase-js";
import { getServerEnv, isLocalSupabase } from "./env.server";
export function supabaseConfig() {
  const env = getServerEnv();
  const url = env.SUPABASE_URL || "";
  const key = env.SUPABASE_ANON_KEY || "";
  if ((!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) && !isLocalSupabase(url)) || !key)
    throw new Error(
      "Connect the Boys & Girlz Supabase project in .env before starting the app.",
    );
  if(!key.startsWith('sb_publishable_')) {let role='';try{role=JSON.parse(atob((key.split('.')[1]||'').replace(/-/g, '+').replace(/_/g, '/'))).role;}catch{/* Invalid keys fail closed below. */}if(role!=='anon')throw new Error('SUPABASE_ANON_KEY must be a public publishable/anon key.');}
  return { url, key };
}
export function publicSupabase() {
  const { url, key } = supabaseConfig();
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
export function storageSupabase() {
  const { url } = supabaseConfig();
  const key = getServerEnv().SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Supabase Storage server key is not configured.");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
