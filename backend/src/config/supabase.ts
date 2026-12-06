import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { env } from './env.js';
import { AppError } from '../middleware/errorHandler.js';

let cachedAdminClient: SupabaseClient | null = null;

export function getSupabaseAdmin(): SupabaseClient {
  if (!env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY.includes('PASTE_YOUR')) {
    throw new AppError(
      'SUPABASE_SERVICE_ROLE_KEY is not configured in backend/.env.',
      500,
      'ERR_SUPABASE_SERVICE_KEY_MISSING'
    );
  }

  if (!cachedAdminClient) {
    cachedAdminClient = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      }
    });
  }

  return cachedAdminClient;
}
