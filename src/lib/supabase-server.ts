import { createClient } from "@supabase/supabase-js";

export function createServiceRoleClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SECRET_KEY!,
    // The secret key is not a signed-in user: nothing to store or refresh.
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}
