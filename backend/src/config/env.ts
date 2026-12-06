import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  PORT: z.coerce.number().default(4000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  SUPABASE_URL: z.string().min(1, 'SUPABASE_URL is required in backend/.env'),
  SUPABASE_SERVICE_ROLE_KEY: z.string().default(''),
  PAYLOAD_ENC_KEY: z.string().min(16, 'PAYLOAD_ENC_KEY must be at least 16 characters')
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  throw new Error(`Invalid backend environment configuration: ${parsed.error.message}`);
}

export const env = parsed.data;
