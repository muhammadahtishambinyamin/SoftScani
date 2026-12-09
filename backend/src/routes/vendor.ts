import crypto from 'node:crypto';
import { NextFunction, Response, Router } from 'express';
import { z } from 'zod';
import { getSupabaseAdmin } from '../config/supabase.js';
import { sendEncryptedJson } from '../middleware/decryptPayload.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  assertVendorPermission,
  assertVendorShopAccess,
  requireVendorUser,
  VendorRequest
} from '../middleware/requireVendorUser.js';

export const vendorRouter = Router();

vendorRouter.use(requireVendorUser);

function assertNoDbError(error: { message: string } | null, code: string): void {
  if (error) {
    throw new AppError(error.message, 400, code);
  }
}

async function generateNextVoucherNo(vendorId: string, voucherType: string): Promise<string> {
  const supabase = getSupabaseAdmin();
  const prefixMap: Record<string, string> = {
    RECEIPT: 'RV',
    PAYMENT: 'PV',
    PRINT_SALE: 'PS',
    REVERSAL: 'REV'
  };
  const prefix = prefixMap[voucherType] || 'VC';
  const { count, error } = await supabase
    .from('tb_vendor_vouchers')
    .select('id', { count: 'exact', head: true })
    .eq('vendor_id', vendorId)
    .eq('voucher_type', voucherType);
  assertNoDbError(error, 'ERR_VOUCHER_SEQ');

  const ym = new Date().toISOString().slice(0, 7).replace('-', '');
  const seq = String((count ?? 0) + 1).padStart(5, '0');
  return `${prefix}-${ym}-${seq}`;
}

async function postVoucherGlEntries(voucherId: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.rpc('pr_post_voucher_to_gl', { p_voucher_id: voucherId });
  assertNoDbError(error, 'ERR_GL_POSTING');
}

// ----------------------------------------------------------------------------
// 1. PROFILE, SHOPS, SUBSCRIPTION & ACCOUNT SETTINGS BOOTSTRAP
// ----------------------------------------------------------------------------
vendorRouter.get('/me', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = req.vendorUser!;
    const supabase = getSupabaseAdmin();

    const [shopsRes, subStatusRes, coaRes, settingsRes] = await Promise.all([
      supabase
        .from('tb_shops')
        .select('*')
        .eq('vendor_id', user.vendor_id)
        .in('id', user.allowed_shop_ids.length ? user.allowed_shop_ids : ['00000000-0000-0000-0000-000000000000'])
        .order('shop_code'),
      supabase.from('vw_platform_vendor_subscription_status').select('*').eq('vendor_id', user.vendor_id).single(),
      supabase.from('tb_vendor_coa').select('*').eq('vendor_id', user.vendor_id).eq('is_active', true).order('account_code'),
      supabase.from('tb_vendor_account_settings').select('*').eq('vendor_id', user.vendor_id)
    ]);

    assertNoDbError(shopsRes.error, 'ERR_FETCH_VENDOR_SHOPS');
    assertNoDbError(subStatusRes.error, 'ERR_FETCH_SUB_STATUS');
    assertNoDbError(coaRes.error, 'ERR_FETCH_COA');
    assertNoDbError(settingsRes.error, 'ERR_FETCH_SETTINGS');

    sendEncryptedJson(res, 200, {
      ok: true,
      user,
      shops: shopsRes.data ?? [],
      subscription: subStatusRes.data,
      coa: coaRes.data ?? [],
      accountSettings: settingsRes.data ?? []
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// 2. LIVE FIFO PRINT QUEUE, CASH APPROVAL (WITH DISCOUNT), REJECTION & REVERSAL
// ----------------------------------------------------------------------------
vendorRouter.get('/jobs', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'QUEUE_MONITOR', 'view');
    const shopId = String(req.query.shopId || '');
    if (!shopId) throw new AppError('shopId query parameter is required.', 400, 'ERR_MISSING_SHOP_ID');
    assertVendorShopAccess(req, shopId);

    const supabase = getSupabaseAdmin();
    // Print Queue only tracks the latest 12-hour working window so daily operations stay fast and focused
    const sinceIso = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();

    const [activeRes, historyRes, completed12hRes] = await Promise.all([
      supabase
        .from('vw_vendor_queue_fifo')
        .select('*')
        .eq('shop_id', shopId)
        .gte('queue_position_ts', sinceIso)
        .order('queue_position_ts', { ascending: true }),
      supabase
        .from('tb_print_jobs')
        .select('*')
        .eq('vendor_id', user.vendor_id)
        .eq('shop_id', shopId)
        .gte('created_at', sinceIso)
        .in('status', ['COMPLETED', 'REVERSED', 'CANCELLED', 'EXPIRED'])
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('tb_print_jobs')
        .select('id', { count: 'exact', head: true })
        .eq('shop_id', shopId)
        .gte('created_at', sinceIso)
        .eq('status', 'COMPLETED')
    ]);

    assertNoDbError(activeRes.error, 'ERR_FETCH_QUEUE');
    assertNoDbError(historyRes.error, 'ERR_FETCH_JOB_HISTORY');
    assertNoDbError(completed12hRes.error, 'ERR_COUNT_COMPLETED_12H');

    sendEncryptedJson(res, 200, {
      ok: true,
      sinceIso,
      completed12hCount: completed12hRes.count ?? 0,
      activeQueue: activeRes.data ?? [],
      recentHistory: historyRes.data ?? []
    });
  } catch (err) {
    next(err);
  }
});

const jobRecordsQuerySchema = z.object({
  shopId: z.string().uuid(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  status: z
    .enum(['ALL', 'PENDING_APPROVAL', 'APPROVED', 'PRINTING', 'COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED', 'REVERSED'])
    .default('ALL'),
  colorMode: z.enum(['ALL', 'COLOR', 'BW']).default('ALL'),
  search: z.string().trim().max(120).optional(),
  sortBy: z.enum(['created_at', 'net_payable', 'total_pages', 'token_number']).default('created_at'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25)
});

interface PostgrestFilterChain {
  eq(col: string, val: string | boolean): PostgrestFilterChain;
  gte(col: string, val: string): PostgrestFilterChain;
  lte(col: string, val: string): PostgrestFilterChain;
  or(filters: string): PostgrestFilterChain;
}

function applyRecordFilters<Q>(
  baseQuery: Q,
  vendorId: string,
  params: z.infer<typeof jobRecordsQuerySchema>
): Q {
  // Cast internally to a flat interface so Supabase Postgrest generic inference does not exceed TS recursion depth
  let query = (baseQuery as unknown as PostgrestFilterChain)
    .eq('vendor_id', vendorId)
    .eq('shop_id', params.shopId);
  if (params.from) query = query.gte('created_at', params.from);
  if (params.to) query = query.lte('created_at', params.to);
  if (params.status !== 'ALL') query = query.eq('status', params.status);
  if (params.colorMode === 'COLOR') query = query.eq('is_color', true);
  if (params.colorMode === 'BW') query = query.eq('is_color', false);
  if (params.search) {
    const safe = params.search.replace(/[%_,()]/g, ' ').trim();
    if (safe) {
      const numeric = /^\d+$/.test(safe);
      query = numeric
        ? query.or(`customer_display_label.ilike.%${safe}%,assigned_printer_name.ilike.%${safe}%,token_number.eq.${safe}`)
        : query.or(
            `customer_display_label.ilike.%${safe}%,assigned_printer_name.ilike.%${safe}%,failure_reason.ilike.%${safe}%,discount_reason.ilike.%${safe}%`
          );
    }
  }
  return query as unknown as Q;
}

vendorRouter.get('/jobs/records', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'QUEUE_MONITOR', 'view');
    const parsed = jobRecordsQuerySchema.parse({
      shopId: req.query.shopId,
      from: req.query.from ? String(req.query.from) : undefined,
      to: req.query.to ? String(req.query.to) : undefined,
      status: req.query.status || 'ALL',
      colorMode: req.query.colorMode || 'ALL',
      search: req.query.search ? String(req.query.search) : undefined,
      sortBy: req.query.sortBy || 'created_at',
      sortDir: req.query.sortDir || 'desc',
      page: req.query.page || 1,
      pageSize: req.query.pageSize || 25
    });
    assertVendorShopAccess(req, parsed.shopId);

    const supabase = getSupabaseAdmin();
    const offset = (parsed.page - 1) * parsed.pageSize;

    const pagedQuery = applyRecordFilters(
      supabase.from('tb_print_jobs').select('*, tb_print_job_files(*)', { count: 'exact' }),
      user.vendor_id,
      parsed
    )
      .order(parsed.sortBy, { ascending: parsed.sortDir === 'asc' })
      .range(offset, offset + parsed.pageSize - 1);

    const statsQuery = applyRecordFilters(
      supabase
        .from('tb_print_jobs')
        .select('status, payment_status, total_pages, copies, is_color, gross_amount, discount_amount, net_payable'),
      user.vendor_id,
      parsed
    ).limit(5000);

    const [pagedRes, statsRes] = await Promise.all([pagedQuery, statsQuery]);
    assertNoDbError(pagedRes.error, 'ERR_FETCH_JOB_RECORDS');
    assertNoDbError(statsRes.error, 'ERR_FETCH_JOB_SUMMARY');

    const totalCount = pagedRes.count ?? 0;
    const totalPages = Math.max(1, Math.ceil(totalCount / parsed.pageSize));
    const jobs = pagedRes.data ?? [];

    const voucherIds = jobs.map((j) => j.voucher_id).filter(Boolean) as string[];
    const voucherMap = new Map<string, { voucher_no: string; payment_channel: string; is_reversed: boolean }>();
    if (voucherIds.length > 0) {
      const { data: vouchers, error: vErr } = await supabase
        .from('tb_vendor_vouchers')
        .select('id, voucher_no, payment_channel, is_reversed')
        .in('id', voucherIds);
      assertNoDbError(vErr, 'ERR_FETCH_RECORD_VOUCHERS');
      for (const v of vouchers ?? []) {
        voucherMap.set(v.id, {
          voucher_no: v.voucher_no,
          payment_channel: v.payment_channel,
          is_reversed: v.is_reversed
        });
      }
    }

    const enriched = jobs.map((j) => ({
      ...j,
      voucher_info: j.voucher_id ? voucherMap.get(j.voucher_id) ?? null : null
    }));

    const statRows = statsRes.data ?? [];
    const summary = statRows.reduce(
      (acc, row) => {
        const sheets = Number(row.total_pages || 0) * Number(row.copies || 1);
        acc.totalRequestedPages += sheets;
        if (row.is_color) acc.colorJobs += 1;
        else acc.bwJobs += 1;

        if (row.status === 'COMPLETED') {
          acc.completedJobs += 1;
          acc.totalPagesPrinted += sheets;
        } else if (row.status === 'PENDING_APPROVAL') {
          acc.pendingJobs += 1;
        } else if (row.status === 'APPROVED' || row.status === 'PRINTING') {
          acc.activePrintingJobs += 1;
        } else if (row.status === 'FAILED') {
          acc.failedJobs += 1;
        } else if (row.status === 'CANCELLED' || row.status === 'REVERSED' || row.status === 'EXPIRED') {
          acc.cancelledOrReversedJobs += 1;
        }

        if (row.payment_status === 'PAID') {
          acc.totalGross += Number(row.gross_amount || 0);
          acc.totalDiscount += Number(row.discount_amount || 0);
          acc.totalNetCollected += Number(row.net_payable || 0);
        }
        return acc;
      },
      {
        totalJobs: totalCount,
        completedJobs: 0,
        pendingJobs: 0,
        activePrintingJobs: 0,
        failedJobs: 0,
        cancelledOrReversedJobs: 0,
        totalPagesPrinted: 0,
        totalRequestedPages: 0,
        colorJobs: 0,
        bwJobs: 0,
        totalGross: 0,
        totalDiscount: 0,
        totalNetCollected: 0
      }
    );

    sendEncryptedJson(res, 200, {
      ok: true,
      page: parsed.page,
      pageSize: parsed.pageSize,
      totalCount,
      totalPages,
      summary,
      jobs: enriched
    });
  } catch (err) {
    next(err);
  }
});

function computeShopJobPrice(
  shop: {
    per_page_bw: number | string;
    per_page_color: number | string;
    per_page_bw_duplex?: number | string | null;
    per_page_color_duplex?: number | string | null;
    duplex_discount_percent?: number | string | null;
    legal_surcharge_per_page?: number | string | null;
    photo_paper_per_page?: number | string | null;
  },
  params: {
    totalPages: number;
    colorPages: number;
    isColor: boolean;
    isDuplex: boolean;
    paperSize: string;
    copies: number;
  }
): { colorPages: number; grossAmount: number } {
  const effectiveColorPages = params.isColor
    ? Math.min(Math.max(params.colorPages, 0), params.totalPages)
    : 0;
  const bwPages = Math.max(params.totalPages - effectiveColorPages, 0);

  const hasExplicitBwDuplex = params.isDuplex && shop.per_page_bw_duplex !== null && shop.per_page_bw_duplex !== undefined;
  const hasExplicitColorDuplex = params.isDuplex && shop.per_page_color_duplex !== null && shop.per_page_color_duplex !== undefined;

  const bwRate = hasExplicitBwDuplex ? Number(shop.per_page_bw_duplex) : Number(shop.per_page_bw);
  const colorRate = hasExplicitColorDuplex ? Number(shop.per_page_color_duplex) : Number(shop.per_page_color);

  let unitTotal =
    params.paperSize.toUpperCase() === 'PHOTO'
      ? params.totalPages * Number(shop.photo_paper_per_page ?? 50)
      : bwPages * bwRate +
        effectiveColorPages * colorRate +
        (params.paperSize.toUpperCase() === 'LEGAL' ? params.totalPages * Number(shop.legal_surcharge_per_page ?? 0) : 0);

  if (params.isDuplex && !hasExplicitBwDuplex && !hasExplicitColorDuplex && Number(shop.duplex_discount_percent ?? 0) > 0) {
    unitTotal = unitTotal * (1 - Number(shop.duplex_discount_percent) / 100);
  }

  return {
    colorPages: effectiveColorPages,
    grossAmount: Number((unitTotal * Math.max(params.copies, 1)).toFixed(2))
  };
}

function buildTaggedDownloadName(job: { id: string; token_number: number; customer_name?: string | null }, originalName: string): string {
  const extMatch = /\.([a-z0-9]{1,8})$/i.exec(originalName.trim());
  const ext = extMatch ? extMatch[1].toLowerCase() : 'pdf';
  const safeName = (job.customer_name || 'Guest')
    .replace(/[^a-z0-9]+/gi, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24) || 'Guest';
  const shortTag = crypto.createHash('sha256').update(job.id).digest('hex').slice(0, 8);
  return `Token${String(job.token_number).padStart(3, '0')}_${safeName}__ssj_${shortTag}.${ext}`;
}

const updateJobSpecsSchema = z.object({
  is_color: z.boolean().optional(),
  color_pages: z.coerce.number().int().min(0).optional(),
  is_duplex: z.boolean().optional(),
  copies: z.coerce.number().int().min(1).max(500).optional(),
  paper_size: z.string().min(2).max(20).optional()
});

vendorRouter.patch('/jobs/:jobId/specs', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'JOB_APPROVAL', 'approve');
    const input = updateJobSpecsSchema.parse(req.body);
    const supabase = getSupabaseAdmin();
    const jobId = String(req.params.jobId);

    const { data: job, error: jobErr } = await supabase
      .from('tb_print_jobs')
      .select('*')
      .eq('id', jobId)
      .eq('vendor_id', user.vendor_id)
      .single();
    if (jobErr || !job) throw new AppError('Print job not found.', 404, 'ERR_JOB_NOT_FOUND');
    assertVendorShopAccess(req, job.shop_id);

    if (job.status !== 'PENDING_APPROVAL' && job.status !== 'HOLD_FOR_EDIT') {
      throw new AppError('Only PENDING_APPROVAL or HOLD_FOR_EDIT jobs can have print specs edited.', 409, 'ERR_JOB_NOT_PENDING');
    }

    const { data: shop, error: sErr } = await supabase
      .from('tb_shops')
      .select('*')
      .eq('id', job.shop_id)
      .single();
    if (sErr || !shop) throw new AppError('Shop not found.', 404, 'ERR_SHOP_NOT_FOUND');

    const nextIsColor = input.is_color ?? job.is_color;
    const nextIsDuplex = input.is_duplex ?? job.is_duplex;
    const nextCopies = input.copies ?? job.copies;
    const nextPaper = input.paper_size ?? job.paper_size;
    const priced = computeShopJobPrice(shop, {
      totalPages: job.total_pages,
      colorPages: input.color_pages ?? (job.color_pages || job.total_pages),
      isColor: nextIsColor,
      isDuplex: nextIsDuplex,
      paperSize: nextPaper,
      copies: nextCopies
    });

    const { data: updated, error: updErr } = await supabase
      .from('tb_print_jobs')
      .update({
        is_color: nextIsColor,
        color_pages: priced.colorPages,
        is_duplex: nextIsDuplex,
        copies: nextCopies,
        paper_size: nextPaper,
        gross_amount: priced.grossAmount
      })
      .eq('id', job.id)
      .in('status', ['PENDING_APPROVAL', 'HOLD_FOR_EDIT'])
      .select()
      .single();
    assertNoDbError(updErr, 'ERR_UPDATE_JOB_SPECS');

    sendEncryptedJson(res, 200, { ok: true, job: updated });
  } catch (err) {
    next(err);
  }
});

vendorRouter.get('/jobs/:jobId/file-url', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'QUEUE_MONITOR', 'view');
    const supabase = getSupabaseAdmin();

    const { data: job, error: jErr } = await supabase
      .from('tb_print_jobs')
      .select('id, vendor_id, shop_id, token_number, customer_name, status')
      .eq('id', String(req.params.jobId))
      .eq('vendor_id', user.vendor_id)
      .single();
    if (jErr || !job) throw new AppError('Print job not found.', 404, 'ERR_JOB_NOT_FOUND');
    assertVendorShopAccess(req, job.shop_id);

    const { data: fileRow, error: fErr } = await supabase
      .from('tb_print_job_files')
      .select('*')
      .eq('job_id', job.id)
      .order('file_order', { ascending: true })
      .limit(1)
      .single();
    if (fErr || !fileRow || !fileRow.storage_path) {
      throw new AppError('No active print file found for this job.', 404, 'ERR_FILE_NOT_FOUND');
    }

    const { data: signed, error: signErr } = await supabase.storage
      .from(fileRow.storage_bucket)
      .createSignedUrl(fileRow.storage_path, 600);
    if (signErr || !signed?.signedUrl) {
      throw new AppError(signErr?.message || 'Unable to generate file preview URL.', 500, 'ERR_SIGNED_URL');
    }

    sendEncryptedJson(res, 200, {
      ok: true,
      file: {
        ...fileRow,
        signed_url: signed.signedUrl,
        download_filename: buildTaggedDownloadName(job, fileRow.original_filename)
      }
    });
  } catch (err) {
    next(err);
  }
});

vendorRouter.post('/jobs/:jobId/hold-download', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'QUEUE_MONITOR', 'view');
    const supabase = getSupabaseAdmin();

    const { data: job, error: jErr } = await supabase
      .from('tb_print_jobs')
      .select('*')
      .eq('id', String(req.params.jobId))
      .eq('vendor_id', user.vendor_id)
      .single();
    if (jErr || !job) throw new AppError('Print job not found.', 404, 'ERR_JOB_NOT_FOUND');
    assertVendorShopAccess(req, job.shop_id);

    if (job.status !== 'PENDING_APPROVAL' && job.status !== 'HOLD_FOR_EDIT') {
      throw new AppError('Only pending or held jobs can be downloaded for editing.', 409, 'ERR_CANNOT_HOLD');
    }

    const { data: fileRow, error: fErr } = await supabase
      .from('tb_print_job_files')
      .select('*')
      .eq('job_id', job.id)
      .order('file_order', { ascending: true })
      .limit(1)
      .single();
    if (fErr || !fileRow || !fileRow.storage_path) {
      throw new AppError('Active print file missing for this job.', 404, 'ERR_FILE_NOT_FOUND');
    }

    const { data: updatedJob, error: updErr } = await supabase
      .from('tb_print_jobs')
      .update({ status: 'HOLD_FOR_EDIT' })
      .eq('id', job.id)
      .in('status', ['PENDING_APPROVAL', 'HOLD_FOR_EDIT'])
      .select()
      .single();
    assertNoDbError(updErr, 'ERR_HOLD_JOB');

    const { data: signed, error: signErr } = await supabase.storage
      .from(fileRow.storage_bucket)
      .createSignedUrl(fileRow.storage_path, 1800);
    if (signErr || !signed?.signedUrl) {
      throw new AppError(signErr?.message || 'Unable to issue download link.', 500, 'ERR_SIGNED_URL');
    }

    sendEncryptedJson(res, 200, {
      ok: true,
      job: updatedJob,
      file: {
        ...fileRow,
        signed_url: signed.signedUrl,
        download_filename: buildTaggedDownloadName(job, fileRow.original_filename),
        short_tag: crypto.createHash('sha256').update(job.id).digest('hex').slice(0, 8)
      }
    });
  } catch (err) {
    next(err);
  }
});

const replaceJobFileSchema = z.object({
  storage_path: z.string().min(3),
  original_filename: z.string().min(1),
  mime_type: z.string().min(1).default('application/pdf'),
  stored_format: z.enum(['PDF', 'DOCX', 'DOC', 'PPTX', 'PPT']).default('PDF'),
  file_size_bytes: z.coerce.number().int().positive(),
  page_count: z.coerce.number().int().min(1).max(2000),
  color_pages: z.coerce.number().int().min(0).max(2000).optional(),
  is_color: z.boolean().optional(),
  is_duplex: z.boolean().optional()
});

vendorRouter.post('/jobs/:jobId/replace-file', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'QUEUE_MONITOR', 'view');
    const input = replaceJobFileSchema.parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data: job, error: jErr } = await supabase
      .from('tb_print_jobs')
      .select('*')
      .eq('id', String(req.params.jobId))
      .eq('vendor_id', user.vendor_id)
      .single();
    if (jErr || !job) throw new AppError('Print job not found.', 404, 'ERR_JOB_NOT_FOUND');
    assertVendorShopAccess(req, job.shop_id);

    if (job.status !== 'PENDING_APPROVAL' && job.status !== 'HOLD_FOR_EDIT') {
      throw new AppError('Only PENDING_APPROVAL or HOLD_FOR_EDIT jobs can receive edited file replacement.', 409, 'ERR_CANNOT_REPLACE');
    }

    const { data: shop, error: sErr } = await supabase
      .from('tb_shops')
      .select('*')
      .eq('id', job.shop_id)
      .single();
    if (sErr || !shop) throw new AppError('Shop not found.', 404, 'ERR_SHOP_NOT_FOUND');

    const { data: existingFiles } = await supabase
      .from('tb_print_job_files')
      .select('*')
      .eq('job_id', job.id)
      .order('file_order', { ascending: true });

    const oldPaths = (existingFiles ?? [])
      .map((f) => f.storage_path as string)
      .filter((p) => Boolean(p) && p !== input.storage_path);
    const bucket = existingFiles?.[0]?.storage_bucket || 'ephemeral-print-jobs';

    const primaryFileId = existingFiles?.[0]?.id;
    if (primaryFileId) {
      const { error: fUpdErr } = await supabase
        .from('tb_print_job_files')
        .update({
          original_filename: input.original_filename,
          mime_type: input.mime_type,
          stored_format: input.stored_format,
          file_size_bytes: input.file_size_bytes,
          page_count: input.page_count,
          storage_path: input.storage_path,
          storage_status: 'ACTIVE'
        })
        .eq('id', primaryFileId);
      assertNoDbError(fUpdErr, 'ERR_REPLACE_FILE_ROW');
    } else {
      const { error: fInsErr } = await supabase.from('tb_print_job_files').insert({
        job_id: job.id,
        shop_id: job.shop_id,
        file_order: 1,
        original_filename: input.original_filename,
        source_format: 'PDF',
        stored_format: input.stored_format,
        mime_type: input.mime_type,
        file_size_bytes: input.file_size_bytes,
        page_count: input.page_count,
        storage_bucket: bucket,
        storage_path: input.storage_path
      });
      assertNoDbError(fInsErr, 'ERR_INSERT_REPLACED_FILE');
    }

    if (oldPaths.length > 0) {
      await supabase.storage.from(bucket).remove(oldPaths);
    }

    const nextIsColor = input.is_color ?? job.is_color;
    const nextIsDuplex = input.is_duplex ?? job.is_duplex;
    const priced = computeShopJobPrice(shop, {
      totalPages: input.page_count,
      colorPages: input.color_pages ?? (nextIsColor ? input.page_count : 0),
      isColor: nextIsColor,
      isDuplex: nextIsDuplex,
      paperSize: job.paper_size,
      copies: job.copies
    });

    const { data: resumedJob, error: jUpdErr } = await supabase
      .from('tb_print_jobs')
      .update({
        status: 'PENDING_APPROVAL',
        total_pages: input.page_count,
        color_pages: priced.colorPages,
        is_color: nextIsColor,
        is_duplex: nextIsDuplex,
        gross_amount: priced.grossAmount
      })
      .eq('id', job.id)
      .select()
      .single();
    assertNoDbError(jUpdErr, 'ERR_RESUME_JOB_AFTER_EDIT');

    sendEncryptedJson(res, 200, { ok: true, job: resumedJob });
  } catch (err) {
    next(err);
  }
});

const approveJobSchema = z.object({
  cash_bank_account_id: z.string().uuid().nullable().optional(),
  payable_amount: z.coerce.number().min(0).optional(),
  confirm_over_amount: z.boolean().default(false),
  discount_amount: z.coerce.number().min(0).default(0),
  discount_reason: z.string().nullable().optional(),
  payment_channel: z.enum(['CASH', 'BANK_TRANSFER', 'JAZZCASH', 'EASYPAISA', 'CARD']).default('CASH')
});

vendorRouter.post('/jobs/:jobId/approve', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'JOB_APPROVAL', 'approve');
    const input = approveJobSchema.parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data: job, error: jobErr } = await supabase
      .from('tb_print_jobs')
      .select('*')
      .eq('id', String(req.params.jobId))
      .eq('vendor_id', user.vendor_id)
      .single();
    if (jobErr || !job) throw new AppError('Print job not found.', 404, 'ERR_JOB_NOT_FOUND');

    assertVendorShopAccess(req, job.shop_id);
    if (job.status !== 'PENDING_APPROVAL') {
      throw new AppError(`Job ${job.customer_display_label} is already ${job.status}.`, 409, 'ERR_JOB_NOT_PENDING');
    }

    const originalGross = Number(job.gross_amount);
    let effectiveGross = originalGross;
    let effectiveDiscount = input.discount_amount;

    if (input.payable_amount !== undefined) {
      if (input.payable_amount > originalGross) {
        if (!input.confirm_over_amount) {
          throw new AppError(
            `Entered amount (Rs. ${input.payable_amount.toFixed(2)}) exceeds actual amount (Rs. ${originalGross.toFixed(2)}). Confirmation required.`,
            400,
            'ERR_CONFIRM_OVER_AMOUNT'
          );
        }
        effectiveGross = input.payable_amount;
        effectiveDiscount = 0;
      } else {
        effectiveGross = originalGross;
        effectiveDiscount = Number((originalGross - input.payable_amount).toFixed(2));
      }
    }

    if (effectiveDiscount > effectiveGross) {
      throw new AppError('Discount cannot exceed gross amount.', 400, 'ERR_INVALID_DISCOUNT');
    }
    if (!user.is_owner && effectiveGross > 0 && (effectiveDiscount / effectiveGross) * 100 > user.max_discount_percent) {
      throw new AppError(`Discount exceeds your allowed maximum (${user.max_discount_percent}%).`, 403, 'ERR_DISCOUNT_LIMIT');
    }

    const { data: settingsRows, error: setErr } = await supabase
      .from('tb_vendor_account_settings')
      .select('*')
      .eq('vendor_id', user.vendor_id);
    assertNoDbError(setErr, 'ERR_ACCOUNT_MAPPING');

    const settings =
      (settingsRows ?? []).find((s) => s.shop_id === job.shop_id) ||
      (settingsRows ?? []).find((s) => s.shop_id === null);
    if (!settings) {
      throw new AppError('Vendor Account Mapping is not configured.', 400, 'ERR_ACCOUNT_MAPPING_MISSING');
    }

    const cashBankAccountId =
      input.cash_bank_account_id ||
      user.default_cash_account_id ||
      (input.payment_channel === 'CASH'
        ? settings.default_cash_account_id
        : settings.default_bank_account_id || settings.default_cash_account_id);

    const incomeAccountId =
      job.is_color && settings.default_color_income_account_id
        ? settings.default_color_income_account_id
        : settings.default_income_account_id;

    // Verify account belongs to vendor and resolve channel from account category
    const { data: accCheck, error: accErr } = await supabase
      .from('tb_vendor_coa')
      .select('id, account_category')
      .eq('id', cashBankAccountId)
      .eq('vendor_id', user.vendor_id)
      .eq('is_active', true)
      .single();
    if (accErr || !accCheck) {
      throw new AppError('Selected Cash/Bank account is invalid or inactive.', 400, 'ERR_INVALID_COA');
    }

    const derivedChannel =
      accCheck.account_category === 'BANK_WALLET' && input.payment_channel === 'CASH'
        ? 'BANK_TRANSFER'
        : input.payment_channel;

    const voucherNo = await generateNextVoucherNo(user.vendor_id, 'PRINT_SALE');
    const { data: voucher, error: vErr } = await supabase
      .from('tb_vendor_vouchers')
      .insert({
        vendor_id: user.vendor_id,
        shop_id: job.shop_id,
        voucher_no: voucherNo,
        voucher_type: 'PRINT_SALE',
        cash_bank_account_id: cashBankAccountId,
        counter_account_id: incomeAccountId,
        discount_account_id: settings.default_discount_account_id,
        gross_amount: effectiveGross,
        discount_amount: effectiveDiscount,
        payment_channel: derivedChannel,
        party_name: job.customer_display_label,
        narration: `Print job ${job.customer_display_label} (${job.total_pages}p x ${job.copies})`,
        print_job_id: job.id,
        created_by_user_id: user.id
      })
      .select()
      .single();
    assertNoDbError(vErr, 'ERR_CREATE_SALE_VOUCHER');

    await postVoucherGlEntries(voucher.id);

    const netPaid = Math.max(effectiveGross - effectiveDiscount, 0);
    const { data: updatedJob, error: updErr } = await supabase
      .from('tb_print_jobs')
      .update({
        gross_amount: effectiveGross,
        discount_amount: effectiveDiscount,
        discount_reason: input.discount_reason ?? (effectiveDiscount > 0 ? 'Counter discount' : null),
        paid_amount: netPaid,
        payment_mode: 'CASH',
        payment_status: 'PAID',
        collected_account_id: cashBankAccountId,
        approved_by_user_id: user.id,
        voucher_id: voucher.id,
        status: 'APPROVED',
        approved_at: new Date().toISOString()
      })
      .eq('id', job.id)
      .eq('status', 'PENDING_APPROVAL')
      .select()
      .single();

    if (updErr || !updatedJob) {
      throw new AppError('Job could not be locked for approval (concurrent update).', 409, 'ERR_APPROVAL_CONFLICT');
    }

    sendEncryptedJson(res, 200, { ok: true, job: updatedJob, voucher });
  } catch (err) {
    next(err);
  }
});

vendorRouter.post('/jobs/:jobId/reject', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'JOB_REJECTION_REVERSAL', 'edit');
    const { reason } = z.object({ reason: z.string().min(2).default('Rejected at counter') }).parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data: job, error: jErr } = await supabase
      .from('tb_print_jobs')
      .select('*')
      .eq('id', String(req.params.jobId))
      .eq('vendor_id', user.vendor_id)
      .single();
    if (jErr || !job) throw new AppError('Print job not found.', 404, 'ERR_JOB_NOT_FOUND');
    assertVendorShopAccess(req, job.shop_id);

    if (job.status !== 'PENDING_APPROVAL' && job.status !== 'HOLD_FOR_EDIT') {
      throw new AppError('Only PENDING_APPROVAL or HOLD_FOR_EDIT jobs can be rejected directly.', 409, 'ERR_NOT_PENDING');
    }

    const { data: rejectedJob, error: updErr } = await supabase
      .from('tb_print_jobs')
      .update({ status: 'CANCELLED', failure_reason: reason })
      .eq('id', job.id)
      .select()
      .single();
    assertNoDbError(updErr, 'ERR_REJECT_JOB');

    await supabase
      .from('tb_print_job_files')
      .update({ storage_status: 'EXPIRED', purged_at: new Date().toISOString() })
      .eq('job_id', job.id)
      .eq('storage_status', 'ACTIVE');

    sendEncryptedJson(res, 200, { ok: true, job: rejectedJob });
  } catch (err) {
    next(err);
  }
});

vendorRouter.post('/jobs/:jobId/reverse', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'JOB_REJECTION_REVERSAL', 'reverse');
    const input = z.object({ reason: z.string().min(3), reopen_job: z.boolean().default(true) }).parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data: job, error: jErr } = await supabase
      .from('tb_print_jobs')
      .select('*')
      .eq('id', req.params.jobId)
      .eq('vendor_id', user.vendor_id)
      .single();
    if (jErr || !job || !job.voucher_id) {
      throw new AppError('Paid print job or linked voucher not found.', 404, 'ERR_JOB_VOUCHER_MISSING');
    }
    assertVendorShopAccess(req, job.shop_id);

    const reversalVoucher = await executeVoucherReversal(user.vendor_id, user.id, job.voucher_id, input.reason, input.reopen_job);
    const { data: updatedJob } = await supabase.from('tb_print_jobs').select('*').eq('id', job.id).single();
    sendEncryptedJson(res, 200, { ok: true, reversalVoucher, job: updatedJob });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// 3. MULTI-PRINTER PRIORITY MANAGEMENT
// ----------------------------------------------------------------------------
vendorRouter.get('/printers', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    assertVendorPermission(req, 'PRINTER_MANAGEMENT', 'view');
    const shopId = String(req.query.shopId || '');
    if (!shopId) throw new AppError('shopId query parameter is required.', 400, 'ERR_MISSING_SHOP_ID');
    assertVendorShopAccess(req, shopId);

    const supabase = getSupabaseAdmin();
    const [printersRes, shopRes] = await Promise.all([
      supabase
        .from('tb_shop_printers')
        .select('*')
        .eq('shop_id', shopId)
        .order('printer_type', { ascending: true })
        .order('priority', { ascending: true }),
      supabase
        .from('tb_shops')
        .select('id, shop_code, shop_name, agent_key_prefix, agent_last_seen_at, agent_version, agent_machine_name')
        .eq('id', shopId)
        .single()
    ]);
    assertNoDbError(printersRes.error, 'ERR_FETCH_PRINTERS');
    assertNoDbError(shopRes.error, 'ERR_FETCH_SHOP_AGENT_META');

    sendEncryptedJson(res, 200, {
      ok: true,
      printers: printersRes.data ?? [],
      agentMeta: shopRes.data ?? null
    });
  } catch (err) {
    next(err);
  }
});

vendorRouter.post('/shops/:shopId/rotate-agent-key', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    assertVendorPermission(req, 'PRINTER_MANAGEMENT', 'edit');
    const shopId = String(req.params.shopId);
    assertVendorShopAccess(req, shopId);

    const rawKey = `sk_live_${crypto.randomBytes(20).toString('hex')}`;
    const hash = crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
    const prefix = rawKey.slice(0, 14);

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tb_shops')
      .update({ agent_secret_hash: hash, agent_key_prefix: prefix })
      .eq('id', shopId)
      .select('id, shop_code, shop_name, agent_key_prefix, agent_last_seen_at, agent_version, agent_machine_name')
      .single();
    assertNoDbError(error, 'ERR_VENDOR_ROTATE_AGENT_KEY');

    sendEncryptedJson(res, 200, { ok: true, agentMeta: data, oneTimeAgentSecret: rawKey });
  } catch (err) {
    next(err);
  }
});

const updatePrinterSchema = z.object({
  display_name: z.string().min(1).optional(),
  priority: z.coerce.number().int().min(1).optional(),
  is_color: z.boolean().optional(),
  supports_duplex: z.boolean().optional(),
  supported_paper_sizes: z.array(z.string()).min(1).optional(),
  max_queue_threshold: z.coerce.number().int().min(1).optional(),
  is_enabled: z.boolean().optional(),
  is_default_fallback: z.boolean().optional()
});

vendorRouter.patch('/printers/:id', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    assertVendorPermission(req, 'PRINTER_MANAGEMENT', 'edit');
    const payload = updatePrinterSchema.parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data: existing, error: fErr } = await supabase
      .from('tb_shop_printers')
      .select('id, shop_id')
      .eq('id', req.params.id)
      .single();
    if (fErr || !existing) throw new AppError('Printer not found.', 404, 'ERR_PRINTER_NOT_FOUND');
    assertVendorShopAccess(req, existing.shop_id);

    const updateBody = {
      ...payload,
      ...(payload.is_color !== undefined ? { printer_type: payload.is_color ? 'COLOR' : 'BW' } : {})
    };

    const { data, error } = await supabase
      .from('tb_shop_printers')
      .update(updateBody)
      .eq('id', existing.id)
      .select()
      .single();
    assertNoDbError(error, 'ERR_UPDATE_PRINTER');
    sendEncryptedJson(res, 200, { ok: true, printer: data });
  } catch (err) {
    next(err);
  }
});

vendorRouter.post('/printers/reorder', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    assertVendorPermission(req, 'PRINTER_MANAGEMENT', 'edit');
    const input = z.object({ shop_id: z.string().uuid(), ordered_printer_ids: z.array(z.string().uuid()).min(1) }).parse(req.body);
    assertVendorShopAccess(req, input.shop_id);

    const supabase = getSupabaseAdmin();
    for (let i = 0; i < input.ordered_printer_ids.length; i++) {
      const { error } = await supabase
        .from('tb_shop_printers')
        .update({ priority: i + 1 })
        .eq('id', input.ordered_printer_ids[i])
        .eq('shop_id', input.shop_id);
      assertNoDbError(error, 'ERR_REORDER_PRINTERS');
    }

    sendEncryptedJson(res, 200, { ok: true });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// 4. SINGLE-LEVEL COA, ACCOUNT MAPPING & SINGLE VOUCHERS + REVERSALS
// ----------------------------------------------------------------------------
vendorRouter.get('/coa', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'COA_MANAGEMENT', 'view');
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('vw_vendor_coa_balances')
      .select('*')
      .eq('vendor_id', user.vendor_id)
      .order('account_code');
    assertNoDbError(error, 'ERR_FETCH_COA_BALANCES');
    sendEncryptedJson(res, 200, { ok: true, accounts: data ?? [] });
  } catch (err) {
    next(err);
  }
});

const coaSchema = z.object({
  account_code: z.string().min(2).max(20),
  account_name: z.string().min(2).max(100),
  account_category: z.enum(['CASH', 'BANK_WALLET', 'INCOME', 'EXPENSE', 'RECEIVABLE', 'PAYABLE', 'EQUITY']),
  opening_balance: z.coerce.number().default(0),
  is_active: z.boolean().default(true)
});

vendorRouter.post('/coa', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'COA_MANAGEMENT', 'create');
    const input = coaSchema.parse(req.body);
    const normal_balance = ['CASH', 'BANK_WALLET', 'EXPENSE', 'RECEIVABLE'].includes(input.account_category)
      ? 'DEBIT'
      : 'CREDIT';

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tb_vendor_coa')
      .insert({ ...input, vendor_id: user.vendor_id, normal_balance })
      .select()
      .single();
    assertNoDbError(error, 'ERR_CREATE_COA');
    sendEncryptedJson(res, 201, { ok: true, account: data });
  } catch (err) {
    next(err);
  }
});

vendorRouter.patch('/coa/:id', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'COA_MANAGEMENT', 'edit');
    const payload = coaSchema.partial().parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase
      .from('tb_vendor_coa')
      .update(payload)
      .eq('id', req.params.id)
      .eq('vendor_id', user.vendor_id)
      .select()
      .single();
    assertNoDbError(error, 'ERR_UPDATE_COA');
    sendEncryptedJson(res, 200, { ok: true, account: data });
  } catch (err) {
    next(err);
  }
});

const accountSettingsSchema = z.object({
  shop_id: z.string().uuid().nullable().optional(),
  default_income_account_id: z.string().uuid(),
  default_color_income_account_id: z.string().uuid().nullable().optional(),
  default_cash_account_id: z.string().uuid(),
  default_bank_account_id: z.string().uuid().nullable().optional(),
  default_discount_account_id: z.string().uuid().nullable().optional()
});

vendorRouter.put('/account-settings', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'ACCOUNT_MAPPING', 'edit');
    const input = accountSettingsSchema.parse(req.body);
    if (input.shop_id) assertVendorShopAccess(req, input.shop_id);

    const supabase = getSupabaseAdmin();
    const query = supabase.from('tb_vendor_account_settings').select('id').eq('vendor_id', user.vendor_id);
    const { data: existing } = input.shop_id
      ? await query.eq('shop_id', input.shop_id).maybeSingle()
      : await query.is('shop_id', null).maybeSingle();

    if (existing) {
      const { data, error } = await supabase
        .from('tb_vendor_account_settings')
        .update({ ...input, updated_at: new Date().toISOString() })
        .eq('id', existing.id)
        .select()
        .single();
      assertNoDbError(error, 'ERR_UPDATE_MAPPING');
      sendEncryptedJson(res, 200, { ok: true, settings: data });
    } else {
      const { data, error } = await supabase
        .from('tb_vendor_account_settings')
        .insert({ ...input, vendor_id: user.vendor_id, shop_id: input.shop_id ?? null })
        .select()
        .single();
      assertNoDbError(error, 'ERR_INSERT_MAPPING');
      sendEncryptedJson(res, 201, { ok: true, settings: data });
    }
  } catch (err) {
    next(err);
  }
});

vendorRouter.get('/vouchers', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'VOUCHER_ENTRY', 'view');
    const shopId = req.query.shopId ? String(req.query.shopId) : null;
    if (shopId) assertVendorShopAccess(req, shopId);

    const supabase = getSupabaseAdmin();
    let q = supabase
      .from('vw_vendor_voucher_ledger')
      .select('*')
      .eq('vendor_id', user.vendor_id)
      .order('voucher_timestamp', { ascending: false })
      .limit(100);
    if (shopId) q = q.eq('shop_id', shopId);

    const { data, error } = await q;
    assertNoDbError(error, 'ERR_FETCH_VOUCHERS');
    sendEncryptedJson(res, 200, { ok: true, vouchers: data ?? [] });
  } catch (err) {
    next(err);
  }
});

const createVoucherSchema = z.object({
  shop_id: z.string().uuid(),
  voucher_type: z.enum(['RECEIPT', 'PAYMENT']),
  cash_bank_account_id: z.string().uuid(),
  counter_account_id: z.string().uuid(),
  gross_amount: z.coerce.number().positive(),
  discount_amount: z.coerce.number().min(0).default(0),
  payment_channel: z.enum(['CASH', 'BANK_TRANSFER', 'JAZZCASH', 'EASYPAISA', 'CARD', 'OTHER']).default('CASH'),
  party_name: z.string().nullable().optional(),
  narration: z.string().nullable().optional(),
  voucher_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
});

vendorRouter.post('/vouchers', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'VOUCHER_ENTRY', 'create');
    const input = createVoucherSchema.parse(req.body);
    assertVendorShopAccess(req, input.shop_id);

    const supabase = getSupabaseAdmin();
    const { data: settingsRows } = await supabase
      .from('tb_vendor_account_settings')
      .select('default_discount_account_id, shop_id')
      .eq('vendor_id', user.vendor_id);
    const settings =
      (settingsRows ?? []).find((s) => s.shop_id === input.shop_id) ||
      (settingsRows ?? []).find((s) => s.shop_id === null);

    const voucherNo = await generateNextVoucherNo(user.vendor_id, input.voucher_type);
    const { data: voucher, error } = await supabase
      .from('tb_vendor_vouchers')
      .insert({
        vendor_id: user.vendor_id,
        shop_id: input.shop_id,
        voucher_no: voucherNo,
        voucher_type: input.voucher_type,
        voucher_date: input.voucher_date ?? new Date().toISOString().slice(0, 10),
        cash_bank_account_id: input.cash_bank_account_id,
        counter_account_id: input.counter_account_id,
        discount_account_id: settings?.default_discount_account_id ?? null,
        gross_amount: input.gross_amount,
        discount_amount: input.discount_amount,
        payment_channel: input.payment_channel,
        party_name: input.party_name ?? null,
        narration: input.narration ?? null,
        created_by_user_id: user.id
      })
      .select()
      .single();
    assertNoDbError(error, 'ERR_CREATE_VOUCHER');

    await postVoucherGlEntries(voucher.id);
    sendEncryptedJson(res, 201, { ok: true, voucher });
  } catch (err) {
    next(err);
  }
});

async function executeVoucherReversal(
  vendorId: string,
  userId: string,
  voucherId: string,
  reason: string,
  reopenJob: boolean
) {
  const supabase = getSupabaseAdmin();
  const { data: orig, error: oErr } = await supabase
    .from('tb_vendor_vouchers')
    .select('*')
    .eq('id', voucherId)
    .eq('vendor_id', vendorId)
    .single();
  if (oErr || !orig) throw new AppError('Voucher not found.', 404, 'ERR_VOUCHER_NOT_FOUND');
  if (orig.is_reversed || orig.voucher_type === 'REVERSAL') {
    throw new AppError('Voucher is already reversed.', 409, 'ERR_ALREADY_REVERSED');
  }

  const revNo = await generateNextVoucherNo(vendorId, 'REVERSAL');
  const { data: revVoucher, error: rErr } = await supabase
    .from('tb_vendor_vouchers')
    .insert({
      vendor_id: vendorId,
      shop_id: orig.shop_id,
      voucher_no: revNo,
      voucher_type: 'REVERSAL',
      cash_bank_account_id: orig.cash_bank_account_id,
      counter_account_id: orig.counter_account_id,
      discount_account_id: orig.discount_account_id,
      gross_amount: orig.gross_amount,
      discount_amount: orig.discount_amount,
      payment_channel: orig.payment_channel,
      party_name: orig.party_name,
      narration: `Reversal of ${orig.voucher_no}: ${reason}`,
      print_job_id: orig.print_job_id,
      created_by_user_id: userId,
      reversal_of_voucher_id: orig.id,
      reversal_reason: reason
    })
    .select()
    .single();
  assertNoDbError(rErr, 'ERR_INSERT_REVERSAL_VOUCHER');

  const { error: markErr } = await supabase
    .from('tb_vendor_vouchers')
    .update({
      is_reversed: true,
      reversed_by_voucher_id: revVoucher.id,
      reversal_reason: reason,
      reversed_at: new Date().toISOString(),
      reversed_by_user_id: userId
    })
    .eq('id', orig.id);
  assertNoDbError(markErr, 'ERR_MARK_VOUCHER_REVERSED');

  await postVoucherGlEntries(revVoucher.id);

  if (orig.print_job_id) {
    if (reopenJob) {
      await supabase
        .from('tb_print_jobs')
        .update({
          payment_status: 'UNPAID',
          paid_amount: 0,
          discount_amount: 0,
          discount_reason: null,
          collected_account_id: null,
          voucher_id: null,
          status: 'PENDING_APPROVAL',
          approved_at: null,
          approved_by_user_id: null
        })
        .eq('id', orig.print_job_id);
    } else {
      await supabase
        .from('tb_print_jobs')
        .update({ payment_status: 'REVERSED', status: 'REVERSED' })
        .eq('id', orig.print_job_id);
    }
  }

  return revVoucher;
}

vendorRouter.post('/vouchers/:id/reverse', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'VOUCHER_ENTRY', 'reverse');
    const input = z.object({ reason: z.string().min(3), reopen_job: z.boolean().default(false) }).parse(req.body);
    const rev = await executeVoucherReversal(user.vendor_id, user.id, String(req.params.id), input.reason, input.reopen_job);
    sendEncryptedJson(res, 201, { ok: true, reversal: rev });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// 5. FINANCIAL ANALYTICS (DAILY, WEEKLY, MONTHLY, PEAK HOURS)
// ----------------------------------------------------------------------------
vendorRouter.get('/reports', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'FINANCIAL_REPORTS', 'view');
    const shopId = req.query.shopId ? String(req.query.shopId) : null;
    if (shopId) assertVendorShopAccess(req, shopId);

    const supabase = getSupabaseAdmin();
    const filterShop = <T extends { eq: (col: string, val: string) => T }>(q: T) =>
      shopId ? q.eq('shop_id', shopId) : q;

    const [dailyRes, weeklyRes, monthlyRes, peakRes] = await Promise.all([
      filterShop(supabase.from('vw_vendor_daily_financials').select('*').eq('vendor_id', user.vendor_id)).order('summary_date', { ascending: false }).limit(31),
      filterShop(supabase.from('vw_vendor_weekly_financials').select('*').eq('vendor_id', user.vendor_id)).order('week_start_date', { ascending: false }).limit(16),
      filterShop(supabase.from('vw_vendor_monthly_financials').select('*').eq('vendor_id', user.vendor_id)).order('month_start_date', { ascending: false }).limit(12),
      filterShop(supabase.from('vw_vendor_peak_hours').select('*').eq('vendor_id', user.vendor_id))
    ]);

    assertNoDbError(dailyRes.error, 'ERR_DAILY_REPORT');
    assertNoDbError(weeklyRes.error, 'ERR_WEEKLY_REPORT');
    assertNoDbError(monthlyRes.error, 'ERR_MONTHLY_REPORT');
    assertNoDbError(peakRes.error, 'ERR_PEAK_REPORT');

    sendEncryptedJson(res, 200, {
      ok: true,
      daily: dailyRes.data ?? [],
      weekly: weeklyRes.data ?? [],
      monthly: monthlyRes.data ?? [],
      peakHours: peakRes.data ?? []
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// 6. VENDOR RBAC: ROLES, MODULE RIGHTS & STAFF USERS
// ----------------------------------------------------------------------------
vendorRouter.get('/rbac', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'USER_MANAGEMENT', 'view');
    const supabase = getSupabaseAdmin();

    const [modulesRes, rolesRes, usersRes] = await Promise.all([
      supabase.from('tb_system_modules').select('*').order('sort_order'),
      supabase.from('tb_vendor_roles').select('*, tb_vendor_role_permissions(*)').eq('vendor_id', user.vendor_id).order('role_name'),
      supabase
        .from('tb_vendor_users')
        .select('*, tb_vendor_roles(role_name), tb_vendor_user_shop_access(shop_id), tb_vendor_user_permission_overrides(*)')
        .eq('vendor_id', user.vendor_id)
        .order('created_at')
    ]);

    assertNoDbError(modulesRes.error, 'ERR_FETCH_MODULES');
    assertNoDbError(rolesRes.error, 'ERR_FETCH_ROLES');
    assertNoDbError(usersRes.error, 'ERR_FETCH_USERS');

    sendEncryptedJson(res, 200, {
      ok: true,
      modules: modulesRes.data ?? [],
      roles: rolesRes.data ?? [],
      users: usersRes.data ?? []
    });
  } catch (err) {
    next(err);
  }
});

const rolePermItemSchema = z.object({
  module_code: z.string(),
  can_view: z.boolean(),
  can_create: z.boolean(),
  can_edit: z.boolean(),
  can_delete: z.boolean(),
  can_approve: z.boolean(),
  can_reverse: z.boolean()
});

function normalizeRolePermission<
  T extends { can_view: boolean; can_create: boolean; can_edit: boolean; can_delete: boolean; can_approve: boolean; can_reverse: boolean }
>(p: T): T {
  return {
    ...p,
    can_view: p.can_view || p.can_create || p.can_edit || p.can_delete || p.can_approve || p.can_reverse
  };
}

vendorRouter.post('/roles', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'USER_MANAGEMENT', 'create');
    const input = z.object({ role_name: z.string().min(2), description: z.string().optional(), permissions: z.array(rolePermItemSchema).default([]) }).parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data: role, error: rErr } = await supabase
      .from('tb_vendor_roles')
      .insert({ vendor_id: user.vendor_id, role_name: input.role_name.trim(), description: input.description ?? null })
      .select()
      .single();
    assertNoDbError(rErr, 'ERR_CREATE_ROLE');

    if (input.permissions.length > 0) {
      const { error: pErr } = await supabase
        .from('tb_vendor_role_permissions')
        .insert(input.permissions.map((p) => ({ ...normalizeRolePermission(p), role_id: role.id })));
      assertNoDbError(pErr, 'ERR_ROLE_PERMS');
    }

    sendEncryptedJson(res, 201, { ok: true, role });
  } catch (err) {
    next(err);
  }
});

vendorRouter.put('/roles/:roleId/permissions', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'USER_MANAGEMENT', 'edit');
    const input = z.object({ permissions: z.array(rolePermItemSchema) }).parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data: role, error: rErr } = await supabase
      .from('tb_vendor_roles')
      .select('id, role_name, is_system_default')
      .eq('id', req.params.roleId)
      .eq('vendor_id', user.vendor_id)
      .single();
    if (rErr || !role) throw new AppError('Role not found.', 404, 'ERR_ROLE_NOT_FOUND');

    for (const rawPerm of input.permissions) {
      const perm = normalizeRolePermission(rawPerm);
      if (role.is_system_default && role.role_name === 'Owner' && perm.module_code === 'USER_MANAGEMENT' && !perm.can_view) {
        throw new AppError('Built-in Owner role must retain User Management rights.', 400, 'ERR_OWNER_ROLE_LOCKED');
      }
      const { error } = await supabase
        .from('tb_vendor_role_permissions')
        .upsert({ ...perm, role_id: role.id }, { onConflict: 'role_id,module_code' });
      assertNoDbError(error, 'ERR_UPSERT_ROLE_PERM');
    }

    sendEncryptedJson(res, 200, { ok: true });
  } catch (err) {
    next(err);
  }
});

const userOverrideItemSchema = z.object({
  module_code: z.string(),
  can_view: z.boolean().nullable(),
  can_create: z.boolean().nullable(),
  can_edit: z.boolean().nullable(),
  can_delete: z.boolean().nullable(),
  can_approve: z.boolean().nullable(),
  can_reverse: z.boolean().nullable()
});

vendorRouter.put('/users/:id/permissions', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'USER_MANAGEMENT', 'edit');
    const input = z.object({ overrides: z.array(userOverrideItemSchema) }).parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data: targetUser, error: uErr } = await supabase
      .from('tb_vendor_users')
      .select('id, vendor_id, is_owner')
      .eq('id', req.params.id)
      .eq('vendor_id', user.vendor_id)
      .single();
    if (uErr || !targetUser) {
      throw new AppError('Vendor user not found.', 404, 'ERR_VENDOR_USER_NOT_FOUND');
    }
    if (targetUser.is_owner) {
      throw new AppError('Primary owner account has full built-in rights across all modules.', 400, 'ERR_OWNER_OVERRIDES_NOT_NEEDED');
    }

    for (const ov of input.overrides) {
      const hasAnyExplicit =
        ov.can_view !== null ||
        ov.can_create !== null ||
        ov.can_edit !== null ||
        ov.can_delete !== null ||
        ov.can_approve !== null ||
        ov.can_reverse !== null;

      if (!hasAnyExplicit) {
        const { error: delErr } = await supabase
          .from('tb_vendor_user_permission_overrides')
          .delete()
          .eq('vendor_user_id', targetUser.id)
          .eq('module_code', ov.module_code);
        assertNoDbError(delErr, 'ERR_DELETE_USER_OVERRIDE');
      } else {
        const hasActionGrant =
          ov.can_create === true ||
          ov.can_edit === true ||
          ov.can_delete === true ||
          ov.can_approve === true ||
          ov.can_reverse === true;

        const { error: upsErr } = await supabase
          .from('tb_vendor_user_permission_overrides')
          .upsert(
            {
              vendor_user_id: targetUser.id,
              module_code: ov.module_code,
              can_view: ov.can_view === false ? false : hasActionGrant ? true : ov.can_view,
              can_create: ov.can_create,
              can_edit: ov.can_edit,
              can_delete: ov.can_delete,
              can_approve: ov.can_approve,
              can_reverse: ov.can_reverse
            },
            { onConflict: 'vendor_user_id,module_code' }
          );
        assertNoDbError(upsErr, 'ERR_UPSERT_USER_OVERRIDE');
      }
    }

    sendEncryptedJson(res, 200, { ok: true });
  } catch (err) {
    next(err);
  }
});

const createVendorUserSchema = z.object({
  full_name: z.string().min(2),
  email: z.string().email(),
  password: z.string().min(8),
  phone: z.string().nullable().optional(),
  role_id: z.string().uuid(),
  default_shop_id: z.string().uuid().nullable().optional(),
  default_cash_account_id: z.string().uuid().nullable().optional(),
  max_discount_percent: z.coerce.number().min(0).max(100).default(100),
  shop_ids: z.array(z.string().uuid()).default([])
});

vendorRouter.post('/users', async (req: VendorRequest, res: Response, next: NextFunction) => {
  const supabase = getSupabaseAdmin();
  let createdAuthId: string | null = null;
  try {
    const user = assertVendorPermission(req, 'USER_MANAGEMENT', 'create');
    const input = createVendorUserSchema.parse(req.body);

    const requestedShopIds = Array.from(
      new Set(input.shop_ids.length > 0 ? input.shop_ids : input.default_shop_id ? [input.default_shop_id] : [])
    );
    if (requestedShopIds.length === 0) {
      throw new AppError('Select at least one allowed shop branch for the user.', 400, 'ERR_MIN_ONE_SHOP');
    }

    const { data: validShops, error: shopCheckErr } = await supabase
      .from('tb_shops')
      .select('id')
      .eq('vendor_id', user.vendor_id)
      .eq('is_active', true)
      .in('id', requestedShopIds);
    assertNoDbError(shopCheckErr, 'ERR_VALIDATE_SHOP_ACCESS');

    const validShopIds = (validShops ?? []).map((s) => s.id as string);
    const allowedSet = new Set(user.is_owner ? validShopIds : validShopIds.filter((id) => user.allowed_shop_ids.includes(id)));
    if (allowedSet.size !== requestedShopIds.length) {
      throw new AppError('One or more selected shop branches are invalid or outside your shop access.', 403, 'ERR_INVALID_SHOP_RIGHTS');
    }

    const effectiveDefaultShopId =
      input.default_shop_id && allowedSet.has(input.default_shop_id) ? input.default_shop_id : requestedShopIds[0];

    const { data: authCreated, error: aErr } = await supabase.auth.admin.createUser({
      email: input.email,
      password: input.password,
      email_confirm: true,
      user_metadata: { full_name: input.full_name, vendor_id: user.vendor_id }
    });
    if (aErr || !authCreated.user) {
      throw new AppError(aErr?.message || 'Failed to create staff auth account.', 400, 'ERR_USER_AUTH_CREATE');
    }
    createdAuthId = authCreated.user.id;

    const { data: vu, error: vuErr } = await supabase
      .from('tb_vendor_users')
      .insert({
        vendor_id: user.vendor_id,
        auth_user_id: createdAuthId,
        role_id: input.role_id,
        default_shop_id: effectiveDefaultShopId,
        default_cash_account_id: input.default_cash_account_id ?? null,
        full_name: input.full_name,
        email: input.email,
        phone: input.phone ?? null,
        max_discount_percent: input.max_discount_percent
      })
      .select()
      .single();
    assertNoDbError(vuErr, 'ERR_CREATE_VENDOR_USER');

    const { error: saErr } = await supabase
      .from('tb_vendor_user_shop_access')
      .insert(requestedShopIds.map((sid) => ({ vendor_user_id: vu.id, shop_id: sid })));
    assertNoDbError(saErr, 'ERR_SHOP_ACCESS_INSERT');

    sendEncryptedJson(res, 201, { ok: true, user: vu });
  } catch (err) {
    if (createdAuthId) {
      await supabase.auth.admin.deleteUser(createdAuthId);
    }
    next(err);
  }
});

const updateVendorUserSchema = z.object({
  full_name: z.string().min(2).optional(),
  phone: z.string().nullable().optional(),
  role_id: z.string().uuid().optional(),
  default_shop_id: z.string().uuid().nullable().optional(),
  default_cash_account_id: z.string().uuid().nullable().optional(),
  max_discount_percent: z.coerce.number().min(0).max(100).optional(),
  is_active: z.boolean().optional(),
  shop_ids: z.array(z.string().uuid()).optional()
});

vendorRouter.patch('/users/:id', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    const user = assertVendorPermission(req, 'USER_MANAGEMENT', 'edit');
    const input = updateVendorUserSchema.parse(req.body);
    const { shop_ids, ...fields } = input;
    const supabase = getSupabaseAdmin();

    const { data: existingUser, error: exErr } = await supabase
      .from('tb_vendor_users')
      .select('id, is_owner, default_shop_id')
      .eq('id', req.params.id)
      .eq('vendor_id', user.vendor_id)
      .single();
    if (exErr || !existingUser) {
      throw new AppError('Vendor user not found.', 404, 'ERR_VENDOR_USER_NOT_FOUND');
    }

    let nextShopIds: string[] | undefined;
    if (!existingUser.is_owner && shop_ids !== undefined) {
      nextShopIds = Array.from(new Set(shop_ids));
      if (nextShopIds.length === 0) {
        throw new AppError('Select at least one allowed shop branch for this user.', 400, 'ERR_MIN_ONE_SHOP');
      }

      const { data: validShops, error: shopCheckErr } = await supabase
        .from('tb_shops')
        .select('id')
        .eq('vendor_id', user.vendor_id)
        .eq('is_active', true)
        .in('id', nextShopIds);
      assertNoDbError(shopCheckErr, 'ERR_VALIDATE_SHOP_ACCESS');

      const validShopIds = (validShops ?? []).map((s) => s.id as string);
      const allowedSet = new Set(user.is_owner ? validShopIds : validShopIds.filter((id) => user.allowed_shop_ids.includes(id)));
      if (allowedSet.size !== nextShopIds.length) {
        throw new AppError('One or more selected shop branches are invalid or outside your shop access.', 403, 'ERR_INVALID_SHOP_RIGHTS');
      }

      const candidateDefault = fields.default_shop_id ?? existingUser.default_shop_id;
      if (!candidateDefault || !allowedSet.has(candidateDefault)) {
        fields.default_shop_id = nextShopIds[0];
      }
    }

    const { data: updated, error } = await supabase
      .from('tb_vendor_users')
      .update(fields)
      .eq('id', req.params.id)
      .eq('vendor_id', user.vendor_id)
      .select()
      .single();
    assertNoDbError(error, 'ERR_UPDATE_VENDOR_USER');

    if (nextShopIds !== undefined) {
      const { error: delErr } = await supabase
        .from('tb_vendor_user_shop_access')
        .delete()
        .eq('vendor_user_id', updated.id);
      assertNoDbError(delErr, 'ERR_CLEAR_SHOP_ACCESS');

      const { error: saErr } = await supabase
        .from('tb_vendor_user_shop_access')
        .insert(nextShopIds.map((sid) => ({ vendor_user_id: updated.id, shop_id: sid })));
      assertNoDbError(saErr, 'ERR_UPDATE_SHOP_ACCESS');
    }

    sendEncryptedJson(res, 200, { ok: true, user: updated });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// 7. SHOP RATE CARDS & SETTINGS (TRIGGERS SETTINGS_VERSION BUMP FOR AGENT)
// ----------------------------------------------------------------------------
const shopSettingsSchema = z.object({
  shop_name: z.string().min(2).optional(),
  per_page_bw: z.coerce.number().min(0).optional(),
  per_page_color: z.coerce.number().min(0).optional(),
  per_page_bw_duplex: z.coerce.number().min(0).nullable().optional(),
  per_page_color_duplex: z.coerce.number().min(0).nullable().optional(),
  duplex_discount_percent: z.coerce.number().min(0).max(100).optional(),
  legal_surcharge_per_page: z.coerce.number().min(0).optional(),
  photo_paper_per_page: z.coerce.number().min(0).optional(),
  default_download_format: z.enum(['ORIGINAL', 'PDF', 'DOCX', 'PPTX']).optional(),
  supported_paper_sizes: z.array(z.string()).min(1).optional(),
  job_id_mode: z.enum(['SCREEN_ONLY', 'HEADER_STAMP', 'FOOTER_TASK_END', 'BANNER_SLIP']).optional(),
  rush_hour_mode_enabled: z.boolean().optional(),
  online_payment_enabled: z.boolean().optional(),
  auto_print_on_online_pay: z.boolean().optional(),
  allow_customer_name_optional: z.boolean().optional()
});

vendorRouter.patch('/shops/:shopId/settings', async (req: VendorRequest, res: Response, next: NextFunction) => {
  try {
    assertVendorPermission(req, 'PRICING_SETTINGS', 'edit');
    const shopId = String(req.params.shopId);
    assertVendorShopAccess(req, shopId);
    const payload = shopSettingsSchema.parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase
      .from('tb_shops')
      .update(payload)
      .eq('id', shopId)
      .select()
      .single();
    assertNoDbError(error, 'ERR_UPDATE_SHOP_SETTINGS');

    sendEncryptedJson(res, 200, { ok: true, shop: data });
  } catch (err) {
    next(err);
  }
});
