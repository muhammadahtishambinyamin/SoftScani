import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { getSupabaseAdmin } from '../config/supabase.js';
import { sendEncryptedJson } from '../middleware/decryptPayload.js';
import { AppError } from '../middleware/errorHandler.js';

export const agentRouter = Router();

const DEFAULT_AGENT_FOLDER_ID = '134sMirBmskyhEaPmHBaLXIje-Zqesei9';
const DEFAULT_AGENT_FOLDER_URL = `https://drive.google.com/drive/folders/${DEFAULT_AGENT_FOLDER_ID}?usp=sharing`;
const DEFAULT_AGENT_DOWNLOAD_URL = 'https://drive.google.com/uc?export=download&id=1idco2aoECc-H0FkbF7Zw1kZmYMXaiieV';

interface CachedReleaseInfo {
  expiresAt: number;
  latestVersion: string;
  downloadUrl: string;
  folderUrl: string;
}

let cachedAgentRelease: CachedReleaseInfo | null = null;

function compareSemverDesc(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function resolveLatestAgentRelease(): Promise<{ latestVersion: string; downloadUrl: string; folderUrl: string }> {
  const folderUrl = (process.env.AGENT_FOLDER_URL || DEFAULT_AGENT_FOLDER_URL).trim();
  const folderMatch = /\/folders\/([A-Za-z0-9_-]+)/.exec(folderUrl);
  const folderId = folderMatch?.[1] || DEFAULT_AGENT_FOLDER_ID;

  if (cachedAgentRelease && Date.now() < cachedAgentRelease.expiresAt) {
    return {
      latestVersion: cachedAgentRelease.latestVersion,
      downloadUrl: cachedAgentRelease.downloadUrl,
      folderUrl: cachedAgentRelease.folderUrl
    };
  }

  let latestVersion = (process.env.AGENT_LATEST_VERSION || '1.0.0').trim();
  let downloadUrl = (process.env.AGENT_DOWNLOAD_URL || DEFAULT_AGENT_DOWNLOAD_URL).trim();

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(`https://drive.google.com/embeddedfolderview?id=${folderId}`, {
      signal: controller.signal
    });
    clearTimeout(timer);

    if (resp.ok) {
      const html = await resp.text();
      const pattern = /file\/d\/([A-Za-z0-9_-]{20,})[^"]*"[\s\S]{0,450}?SoftScani-Setup-v([0-9]+(?:\.[0-9]+){1,3})\.exe/gi;
      const found: Array<{ fileId: string; version: string }> = [];
      let m: RegExpExecArray | null;
      while ((m = pattern.exec(html)) !== null) {
        found.push({ fileId: m[1], version: m[2] });
      }
      if (found.length > 0) {
        found.sort((x, y) => compareSemverDesc(x.version, y.version));
        const newest = found[0];
        if (!process.env.AGENT_LATEST_VERSION || compareSemverDesc(newest.version, latestVersion) < 0) {
          latestVersion = newest.version;
          downloadUrl = `https://drive.google.com/uc?export=download&id=${newest.fileId}`;
        }
      }
    }
  } catch {
    // Fall back to configured/default version if Google Drive folder lookup fails transiently
  }

  cachedAgentRelease = {
    expiresAt: Date.now() + 2 * 60 * 1000,
    latestVersion,
    downloadUrl,
    folderUrl
  };

  return { latestVersion, downloadUrl, folderUrl };
}

agentRouter.get('/version', async (_req: Request, res: Response) => {
  const release = await resolveLatestAgentRelease();
  res.status(200).json({ ok: true, ...release });
});

const uuidSchema = z.string().uuid('Invalid UUID identifier.');

function extractAgentCredentials(req: Request): { shopId: string; rawSecret: string } {
  const shopIdHeader = String(req.headers['x-shop-id'] ?? '').trim();
  const secretHeader = String(req.headers['x-agent-secret'] ?? '').trim();
  const parsedShop = uuidSchema.safeParse(shopIdHeader);
  if (!parsedShop.success || !secretHeader) {
    throw new AppError('Missing or invalid x-shop-id / x-agent-secret agent credentials.', 401, 'ERR_AGENT_CREDENTIALS');
  }
  return { shopId: parsedShop.data, rawSecret: secretHeader };
}

function mapAgentRpcError(err: { message: string } | null, fallbackCode: string): never {
  const msg = err?.message || 'Agent operation failed.';
  if (/unauthorized|invalid shop credentials/i.test(msg)) {
    throw new AppError(msg, 401, 'ERR_AGENT_UNAUTHORIZED');
  }
  if (/subscription.*inactive|expired|locked/i.test(msg)) {
    throw new AppError(msg, 403, 'ERR_SUBSCRIPTION_LOCKED');
  }
  throw new AppError(msg, 400, fallbackCode);
}

async function issueAndSaveShopAgentSecret(shopId: string): Promise<string> {
  const rawKey = `sk_live_${crypto.randomBytes(20).toString('hex')}`;
  const hash = crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
  const prefix = rawKey.slice(0, 14);

  const supabase = getSupabaseAdmin();
  const { error } = await supabase
    .from('tb_shops')
    .update({ agent_secret_hash: hash, agent_key_prefix: prefix })
    .eq('id', shopId);
  if (error) {
    throw new AppError(error.message, 400, 'ERR_PAIR_SAVE_SECRET');
  }
  return rawKey;
}

async function resolveAuthorizedShopsForAuthUser(authUserId: string) {
  const supabase = getSupabaseAdmin();

  const { data: vu, error: vuErr } = await supabase
    .from('tb_vendor_users')
    .select('id, vendor_id, full_name, email, is_owner, is_active, tb_vendor_roles(role_name)')
    .eq('auth_user_id', authUserId)
    .single();

  if (vuErr || !vu) {
    throw new AppError('Account is not registered as a SoftScani Vendor Portal user.', 403, 'ERR_NOT_VENDOR_USER');
  }
  if (!vu.is_active) {
    throw new AppError('Your vendor staff account is inactive.', 403, 'ERR_USER_INACTIVE');
  }

  const { data: vendorRow, error: vErr } = await supabase
    .from('tb_vendors')
    .select('id, business_name, is_active')
    .eq('id', vu.vendor_id)
    .single();
  if (vErr || !vendorRow || !vendorRow.is_active) {
    throw new AppError('Vendor organization is inactive.', 403, 'ERR_VENDOR_INACTIVE');
  }

  const { data: allShops, error: sErr } = await supabase
    .from('tb_shops')
    .select('id, shop_code, shop_name, is_active')
    .eq('vendor_id', vu.vendor_id)
    .eq('is_active', true)
    .order('shop_code');
  if (sErr) {
    throw new AppError(sErr.message, 400, 'ERR_FETCH_VENDOR_SHOPS');
  }

  let authorizedShops = allShops ?? [];
  if (!vu.is_owner) {
    const { data: accessRows, error: aErr } = await supabase
      .from('tb_vendor_user_shop_access')
      .select('shop_id')
      .eq('vendor_user_id', vu.id);
    if (aErr) {
      throw new AppError(aErr.message, 400, 'ERR_FETCH_SHOP_ACCESS');
    }
    const allowedSet = new Set((accessRows ?? []).map((r) => r.shop_id));
    authorizedShops = authorizedShops.filter((s) => allowedSet.has(s.id));
  }

  if (authorizedShops.length === 0) {
    throw new AppError('No active shops assigned to your user account.', 403, 'ERR_NO_ASSIGNED_SHOPS');
  }

  const roleRelation = vu.tb_vendor_roles as unknown as { role_name?: string } | Array<{ role_name?: string }> | null;
  const roleName = Array.isArray(roleRelation) ? roleRelation[0]?.role_name : roleRelation?.role_name;

  return {
    user: {
      id: vu.id,
      vendor_id: vu.vendor_id,
      full_name: vu.full_name,
      email: vu.email,
      is_owner: vu.is_owner,
      role_name: roleName || 'Staff'
    },
    shops: authorizedShops
  };
}

// ----------------------------------------------------------------------------
// 1. ZERO-FRICTION VENDOR SIGN-IN & AUTOMATIC SHOP PAIRING FOR WINDOWS AGENT
// ----------------------------------------------------------------------------
const agentLoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1)
});

agentRouter.post('/login', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = agentLoginSchema.parse(req.body ?? {});

    // Ephemeral client prevents mutating cached service-role admin auth headers
    const authVerifier = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const { data: authData, error: authErr } = await authVerifier.auth.signInWithPassword({
      email: input.email.trim(),
      password: input.password
    });

    if (authErr || !authData.user || !authData.session) {
      throw new AppError('Invalid email or password.', 401, 'ERR_AGENT_LOGIN_INVALID');
    }

    const { user, shops } = await resolveAuthorizedShopsForAuthUser(authData.user.id);

    sendEncryptedJson(res, 200, {
      ok: true,
      user,
      sessionToken: authData.session.access_token,
      shops: shops.map((s) => ({
        shop_id: s.id,
        shop_code: s.shop_code,
        shop_name: s.shop_name
      }))
    });
  } catch (err) {
    next(err);
  }
});

agentRouter.post('/pair-shop', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authHeader = String(req.headers.authorization || '');
    if (!authHeader.startsWith('Bearer ')) {
      throw new AppError('Missing session authorization token. Sign in again.', 401, 'ERR_PAIR_UNAUTHORIZED');
    }
    const token = authHeader.slice('Bearer '.length).trim();
    const { shop_id } = z.object({ shop_id: z.string().uuid() }).parse(req.body ?? {});

    const supabase = getSupabaseAdmin();
    const { data: userRes, error: uErr } = await supabase.auth.getUser(token);
    if (uErr || !userRes.user) {
      throw new AppError('Session expired. Sign in again.', 401, 'ERR_PAIR_SESSION_EXPIRED');
    }

    const { shops } = await resolveAuthorizedShopsForAuthUser(userRes.user.id);
    const chosen = shops.find((s) => s.id === shop_id);
    if (!chosen) {
      throw new AppError('You are not authorized to pair with this shop.', 403, 'ERR_SHOP_ACCESS_DENIED');
    }

    const [rawSecret, configuredRes] = await Promise.all([
      issueAndSaveShopAgentSecret(chosen.id),
      supabase
        .from('tb_shop_printers')
        .select('id, is_enabled')
        .eq('shop_id', chosen.id)
    ]);
    if (configuredRes.error) {
      throw new AppError(configuredRes.error.message, 400, 'ERR_CHECK_SHOP_PRINTERS');
    }
    const hasConfiguredPrinters = (configuredRes.data ?? []).some((p) => p.is_enabled);

    sendEncryptedJson(res, 200, {
      ok: true,
      pairing: {
        shop_id: chosen.id,
        shop_code: chosen.shop_code,
        shop_name: chosen.shop_name,
        agent_secret: rawSecret,
        has_configured_printers: hasConfiguredPrinters
      }
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// 2. HEARTBEAT, PRIORITY CONFIGURATION, JOB POLLING & STORAGE PURGE
// ----------------------------------------------------------------------------
const printerReportSchema = z.object({
  os_printer_name: z.string().min(1).max(200),
  display_name: z.string().max(200).optional(),
  is_color: z.boolean().default(false),
  supported_paper_sizes: z.array(z.string()).default(['A4', 'Letter']),
  supports_duplex: z.boolean().default(false),
  spooler_status: z.enum(['READY', 'PRINTING', 'OFFLINE', 'PAPER_OUT', 'ERROR', 'UNKNOWN']).default('UNKNOWN'),
  work_offline: z.boolean().default(false),
  jobs_in_queue: z.coerce.number().int().min(0).default(0)
});

const heartbeatSchema = z.object({
  agent_version: z.string().max(50).optional(),
  machine_name: z.string().max(120).optional(),
  printers: z.array(printerReportSchema).nullable().optional()
});

agentRouter.post('/heartbeat', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { shopId, rawSecret } = extractAgentCredentials(req);
    const input = heartbeatSchema.parse(req.body ?? {});
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('pr_agent_sync_and_heartbeat', {
      p_shop_id: shopId,
      p_raw_secret: rawSecret,
      p_agent_version: input.agent_version ?? null,
      p_machine_name: input.machine_name ?? null,
      p_printers: input.printers ?? null
    });

    if (error) mapAgentRpcError(error, 'ERR_AGENT_HEARTBEAT');
    sendEncryptedJson(res, 200, { ok: true, sync: data });
  } catch (err) {
    next(err);
  }
});

const configurePrintersSchema = z.object({
  printers: z.array(
    z.object({
      os_printer_name: z.string().min(1).max(200),
      display_name: z.string().min(1).max(200),
      printer_type: z.enum(['COLOR', 'BW']),
      priority: z.coerce.number().int().min(1).max(100),
      supports_duplex: z.boolean().default(false),
      supported_paper_sizes: z.array(z.string()).min(1).default(['A4', 'Letter']),
      max_queue_threshold: z.coerce.number().int().min(1).max(200).default(5),
      is_enabled: z.boolean().default(true),
      is_default_fallback: z.boolean().default(false),
      spooler_status: z.enum(['READY', 'PRINTING', 'OFFLINE', 'PAPER_OUT', 'ERROR', 'UNKNOWN']).default('UNKNOWN'),
      work_offline: z.boolean().default(false),
      jobs_in_queue: z.coerce.number().int().min(0).default(0)
    })
  )
});

agentRouter.post('/printers/configure', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { shopId, rawSecret } = extractAgentCredentials(req);
    const input = configurePrintersSchema.parse(req.body ?? {});
    const supabase = getSupabaseAdmin();

    const { data: verified, error: authErr } = await supabase.rpc('pr_verify_agent_secret', {
      p_shop_id: shopId,
      p_raw_secret: rawSecret
    });
    if (authErr || !verified) {
      throw new AppError('Unauthorized Windows Print Agent.', 401, 'ERR_AGENT_UNAUTHORIZED');
    }

    const configuredKeys = new Set(input.printers.map((p) => `${p.os_printer_name}::${p.printer_type}`));
    const { data: existingRows, error: exErr } = await supabase
      .from('tb_shop_printers')
      .select('id, os_printer_name, printer_type')
      .eq('shop_id', shopId);
    if (exErr) mapAgentRpcError(exErr, 'ERR_FETCH_EXISTING_PRINTERS');

    const toDeleteIds = (existingRows ?? [])
      .filter((r) => !configuredKeys.has(`${r.os_printer_name}::${r.printer_type}`))
      .map((r) => r.id);

    if (toDeleteIds.length > 0) {
      const { error: delErr } = await supabase
        .from('tb_shop_printers')
        .delete()
        .in('id', toDeleteIds)
        .eq('shop_id', shopId);
      if (delErr) mapAgentRpcError(delErr, 'ERR_DELETE_UNSELECTED_PRINTERS');
    }

    // Normalize per-type contiguous priorities cleanly (#1, #2... inside COLOR and separately inside BW)
    const counters: Record<'COLOR' | 'BW', number> = { COLOR: 0, BW: 0 };
    if (input.printers.length > 0) {
      const sortedByInputPriority = [...input.printers].sort((a, b) => a.priority - b.priority);
      const rows = sortedByInputPriority.map((p) => {
        counters[p.printer_type] += 1;
        return {
          shop_id: shopId,
          os_printer_name: p.os_printer_name,
          display_name: p.display_name,
          printer_type: p.printer_type,
          is_color: p.printer_type === 'COLOR',
          priority: counters[p.printer_type],
          supports_duplex: p.supports_duplex,
          supported_paper_sizes: p.supported_paper_sizes,
          max_queue_threshold: p.max_queue_threshold,
          is_enabled: p.is_enabled,
          is_default_fallback: p.is_default_fallback,
          spooler_status: p.spooler_status,
          work_offline: p.work_offline,
          jobs_in_queue: p.jobs_in_queue,
          last_heartbeat_at: new Date().toISOString()
        };
      });

      const { error: upsErr } = await supabase
        .from('tb_shop_printers')
        .upsert(rows, { onConflict: 'shop_id,os_printer_name,printer_type' });
      if (upsErr) mapAgentRpcError(upsErr, 'ERR_SAVE_CONFIGURED_PRINTERS');
    }

    const { data: syncData, error: syncErr } = await supabase.rpc('pr_agent_sync_and_heartbeat', {
      p_shop_id: shopId,
      p_raw_secret: rawSecret,
      p_agent_version: null,
      p_machine_name: null,
      p_printers: null
    });
    if (syncErr) mapAgentRpcError(syncErr, 'ERR_AGENT_SYNC_AFTER_CONFIGURE');

    sendEncryptedJson(res, 200, { ok: true, sync: syncData });
  } catch (err) {
    next(err);
  }
});

interface RawAgentFileItem {
  file_id: string;
  file_order: number;
  original_filename: string;
  stored_format: string;
  storage_bucket: string;
  storage_path: string;
  layout_spec: unknown;
}

agentRouter.post('/jobs/poll', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { shopId, rawSecret } = extractAgentCredentials(req);
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('pr_agent_fetch_approved_jobs', {
      p_shop_id: shopId,
      p_raw_secret: rawSecret
    });
    if (error) mapAgentRpcError(error, 'ERR_AGENT_FETCH_JOBS');

    const rawJobs = (Array.isArray(data) ? data : []) as Array<{
      job_id: string;
      token_number: number;
      customer_display_label: string;
      total_pages: number;
      copies: number;
      is_color: boolean;
      is_duplex: boolean;
      paper_size: string;
      page_orientation: string;
      quality_preset: string;
      job_id_mode: string;
      files: RawAgentFileItem[];
    }>;

    // Issue short-lived signed download URLs (2 min TTL) so desktop agent never stores Supabase service credentials
    const jobsWithUrls = await Promise.all(
      rawJobs.map(async (job) => {
        const files = await Promise.all(
          (job.files ?? []).map(async (f) => {
            const { data: signed, error: signErr } = await supabase.storage
              .from(f.storage_bucket)
              .createSignedUrl(f.storage_path, 120);
            if (signErr || !signed?.signedUrl) {
              throw new AppError(
                `Failed to sign ephemeral file ${f.original_filename}: ${signErr?.message || 'missing URL'}`,
                500,
                'ERR_SIGN_AGENT_FILE'
              );
            }
            return {
              ...f,
              signed_url: signed.signedUrl
            };
          })
        );
        return { ...job, files };
      })
    );

    sendEncryptedJson(res, 200, { ok: true, jobs: jobsWithUrls });
  } catch (err) {
    next(err);
  }
});

agentRouter.post('/jobs/:jobId/claim', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { shopId, rawSecret } = extractAgentCredentials(req);
    const jobId = uuidSchema.parse(String(req.params.jobId));
    const { printer_name } = z.object({ printer_name: z.string().min(1) }).parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('pr_claim_print_job_for_agent', {
      p_shop_id: shopId,
      p_raw_secret: rawSecret,
      p_job_id: jobId,
      p_printer_name: printer_name
    });
    if (error) mapAgentRpcError(error, 'ERR_AGENT_CLAIM_JOB');

    sendEncryptedJson(res, 200, { ok: true, claimed: Boolean(data) });
  } catch (err) {
    next(err);
  }
});

agentRouter.post('/jobs/:jobId/complete', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { shopId, rawSecret } = extractAgentCredentials(req);
    const jobId = uuidSchema.parse(String(req.params.jobId));
    const { printer_name } = z.object({ printer_name: z.string().optional() }).parse(req.body ?? {});
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('pr_complete_print_job_from_agent', {
      p_shop_id: shopId,
      p_raw_secret: rawSecret,
      p_job_id: jobId,
      p_printer_name: printer_name ?? null
    });
    if (error) mapAgentRpcError(error, 'ERR_AGENT_COMPLETE_JOB');

    const purgedRows = (Array.isArray(data) ? data : []) as Array<{ storage_bucket: string; storage_path: string }>;
    const pathsByBucket = new Map<string, string[]>();
    for (const row of purgedRows) {
      if (!row.storage_bucket || !row.storage_path) continue;
      const list = pathsByBucket.get(row.storage_bucket) ?? [];
      list.push(row.storage_path);
      pathsByBucket.set(row.storage_bucket, list);
    }

    let removedObjects = 0;
    for (const [bucket, paths] of pathsByBucket.entries()) {
      const { error: rmErr } = await supabase.storage.from(bucket).remove(paths);
      if (rmErr) {
        console.error(`Zero-retention storage cleanup failed for ${bucket}:`, rmErr.message);
      } else {
        removedObjects += paths.length;
      }
    }

    sendEncryptedJson(res, 200, { ok: true, purgedFiles: removedObjects });
  } catch (err) {
    next(err);
  }
});

agentRouter.post('/jobs/:jobId/fail', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { shopId, rawSecret } = extractAgentCredentials(req);
    const jobId = uuidSchema.parse(String(req.params.jobId));
    const { reason } = z.object({ reason: z.string().min(2).max(400) }).parse(req.body);
    const supabase = getSupabaseAdmin();

    const { error } = await supabase.rpc('pr_fail_print_job_from_agent', {
      p_shop_id: shopId,
      p_raw_secret: rawSecret,
      p_job_id: jobId,
      p_reason: reason
    });
    if (error) mapAgentRpcError(error, 'ERR_AGENT_FAIL_JOB');

    sendEncryptedJson(res, 200, { ok: true });
  } catch (err) {
    next(err);
  }
});
