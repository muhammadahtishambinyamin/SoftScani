import crypto from 'node:crypto';
import { NextFunction, Response, Router } from 'express';
import { z } from 'zod';
import { getSupabaseAdmin } from '../config/supabase.js';
import { sendEncryptedJson } from '../middleware/decryptPayload.js';
import { AppError } from '../middleware/errorHandler.js';
import { AdminRequest, requirePlatformAdmin } from '../middleware/requirePlatformAdmin.js';

export const adminRouter = Router();

adminRouter.use(requirePlatformAdmin);

function generateAgentKey(): { rawKey: string; hash: string; prefix: string } {
  const rawKey = `sk_live_${crypto.randomBytes(20).toString('hex')}`;
  const hash = crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
  return { rawKey, hash, prefix: rawKey.slice(0, 14) };
}

function assertNoDbError(error: { message: string; code?: string } | null, code: string): void {
  if (error) {
    throw new AppError(error.message, 400, code);
  }
}

// ----------------------------------------------------------------------------
// 1. PROFILE & OVERVIEW
// ----------------------------------------------------------------------------
adminRouter.get('/me', (req: AdminRequest, res: Response) => {
  sendEncryptedJson(res, 200, { ok: true, admin: req.platformAdmin });
});

adminRouter.get('/overview', async (_req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const supabase = getSupabaseAdmin();
    const [vendorStatusRes, receivingRes, shopsRes] = await Promise.all([
      supabase.from('vw_platform_vendor_subscription_status').select('*').order('business_name'),
      supabase.from('vw_platform_receiving_ledger').select('*'),
      supabase.from('tb_shops').select('id, is_active')
    ]);

    assertNoDbError(vendorStatusRes.error, 'ERR_OVERVIEW_VENDORS');
    assertNoDbError(receivingRes.error, 'ERR_OVERVIEW_RECEIVING');
    assertNoDbError(shopsRes.error, 'ERR_OVERVIEW_SHOPS');

    const vendors = vendorStatusRes.data ?? [];
    const receiving = receivingRes.data ?? [];
    const shops = shopsRes.data ?? [];

    const totalReceivableBalance = receiving.reduce(
      (sum, row) => sum + Number(row.subscription_balance_due || 0),
      0
    );
    const totalCollected = receiving.reduce((sum, row) => sum + Number(row.paid_amount || 0), 0);

    sendEncryptedJson(res, 200, {
      ok: true,
      kpis: {
        totalVendors: vendors.length,
        activeSubscribedVendors: vendors.filter((v) => v.is_service_allowed).length,
        totalShops: shops.length,
        activeShops: shops.filter((s) => s.is_active).length,
        totalCollected,
        totalReceivableBalance
      },
      vendorStatuses: vendors
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// 2. SUBSCRIPTION PLANS
// ----------------------------------------------------------------------------
const planSchema = z.object({
  plan_code: z.string().min(2).max(40),
  plan_name: z.string().min(2).max(100),
  description: z.string().optional().nullable(),
  billing_cycle_days: z.coerce.number().int().positive().default(30),
  base_monthly_fee: z.coerce.number().nonnegative(),
  commission_percent: z.coerce.number().min(0).max(100).default(0),
  max_shops: z.coerce.number().int().min(1).default(1),
  max_users_per_shop: z.coerce.number().int().min(1).default(3),
  monthly_page_limit: z.coerce.number().int().positive().nullable().optional(),
  allow_online_payments: z.boolean().default(true),
  allow_custom_branding: z.boolean().default(false),
  is_active: z.boolean().default(true)
});

adminRouter.get('/plans', async (_req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tb_platform_plans')
      .select('*')
      .order('base_monthly_fee', { ascending: true });
    assertNoDbError(error, 'ERR_FETCH_PLANS');
    sendEncryptedJson(res, 200, { ok: true, plans: data });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/plans', async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const payload = planSchema.parse(req.body);
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.from('tb_platform_plans').insert(payload).select().single();
    assertNoDbError(error, 'ERR_CREATE_PLAN');
    sendEncryptedJson(res, 201, { ok: true, plan: data });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/plans/:id', async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const payload = planSchema.partial().parse(req.body);
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tb_platform_plans')
      .update(payload)
      .eq('id', req.params.id)
      .select()
      .single();
    assertNoDbError(error, 'ERR_UPDATE_PLAN');
    sendEncryptedJson(res, 200, { ok: true, plan: data });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// 3. VENDORS, UNIFIED ONBOARDING & SEPARATE VENDOR EDIT
// ----------------------------------------------------------------------------
const onboardVendorSchema = z.object({
  vendor_code: z.string().min(2).max(40).optional(),
  business_name: z.string().min(2).max(120),
  owner_name: z.string().min(2).max(120),
  email: z.string().email(),
  password: z.string().min(8),
  phone: z.string().optional().nullable(),
  city: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  plan_id: z.string().uuid(),
  custom_max_shops: z.coerce.number().int().min(1).nullable().optional(),
  custom_monthly_fee: z.coerce.number().nonnegative().nullable().optional(),
  subscription: z.object({
    billing_cycle_label: z.string().min(2),
    agreed_amount: z.coerce.number().nonnegative(),
    discount_amount: z.coerce.number().nonnegative().default(0),
    start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    grace_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    status: z.enum(['ACTIVE', 'GRACE_PERIOD', 'SUSPENDED', 'EXPIRED']).default('ACTIVE')
  }),
  initial_shop: z.object({
    shop_code: z.string().min(2).max(40).optional(),
    shop_name: z.string().min(2).max(120),
    qr_slug: z.string().min(2).max(60).optional(),
    per_page_bw: z.coerce.number().nonnegative().default(5),
    per_page_color: z.coerce.number().nonnegative().default(20)
  })
});

adminRouter.get('/vendors', async (_req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tb_vendors')
      .select('*, tb_platform_plans(plan_code, plan_name, max_shops, base_monthly_fee), tb_shops(id, shop_code, shop_name, is_active)')
      .order('created_at', { ascending: false });
    assertNoDbError(error, 'ERR_FETCH_VENDORS');
    sendEncryptedJson(res, 200, { ok: true, vendors: data });
  } catch (err) {
    next(err);
  }
});

function makeSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'shop';
}

adminRouter.post('/vendors/onboard', async (req: AdminRequest, res: Response, next: NextFunction) => {
  const supabase = getSupabaseAdmin();
  let createdAuthUserId: string | null = null;
  let createdVendorId: string | null = null;

  try {
    const input = onboardVendorSchema.parse(req.body);

    const { count: vendorCount, error: vCountErr } = await supabase
      .from('tb_vendors')
      .select('id', { count: 'exact', head: true });
    assertNoDbError(vCountErr, 'ERR_VENDOR_COUNT');

    const vendorCode =
      input.vendor_code?.trim() || `VND-${String((vendorCount ?? 0) + 1).padStart(4, '0')}`;
    const firstShopCode = input.initial_shop.shop_code?.trim() || `${vendorCode}-1`;
    const firstQrSlug =
      input.initial_shop.qr_slug?.trim() ||
      `${makeSlug(input.initial_shop.shop_name)}-${firstShopCode.toLowerCase()}`;

    const { data: authCreated, error: authErr } = await supabase.auth.admin.createUser({
      email: input.email,
      password: input.password,
      email_confirm: true,
      user_metadata: { full_name: input.owner_name, role: 'vendor_owner' }
    });
    if (authErr || !authCreated.user) {
      throw new AppError(authErr?.message || 'Failed to create vendor auth login.', 400, 'ERR_AUTH_CREATE');
    }
    createdAuthUserId = authCreated.user.id;

    const { data: vendor, error: vendorErr } = await supabase
      .from('tb_vendors')
      .insert({
        vendor_code: vendorCode,
        business_name: input.business_name,
        owner_name: input.owner_name,
        owner_auth_user_id: createdAuthUserId,
        email: input.email,
        phone: input.phone ?? null,
        city: input.city ?? null,
        address: input.address ?? null,
        current_plan_id: input.plan_id,
        custom_max_shops: input.custom_max_shops ?? null,
        custom_monthly_fee: input.custom_monthly_fee ?? null
      })
      .select()
      .single();
    if (vendorErr || !vendor) {
      throw new AppError(vendorErr?.message || 'Failed to create vendor record.', 400, 'ERR_VENDOR_CREATE');
    }
    createdVendorId = vendor.id;

    const { data: ownerRole, error: roleErr } = await supabase
      .from('tb_vendor_roles')
      .select('id')
      .eq('vendor_id', vendor.id)
      .eq('role_name', 'Owner')
      .single();
    if (roleErr || !ownerRole) {
      throw new AppError(roleErr?.message || 'Auto-seeded Owner role not found.', 500, 'ERR_SEED_ROLE_MISSING');
    }

    const { data: subscription, error: subErr } = await supabase
      .from('tb_vendor_subscriptions')
      .insert({
        vendor_id: vendor.id,
        plan_id: input.plan_id,
        billing_cycle_label: input.subscription.billing_cycle_label,
        agreed_amount: input.subscription.agreed_amount,
        discount_amount: input.subscription.discount_amount,
        start_date: input.subscription.start_date,
        end_date: input.subscription.end_date,
        grace_until: input.subscription.grace_until ?? null,
        status: input.subscription.status,
        updated_by_admin_id: req.platformAdmin!.id
      })
      .select()
      .single();
    if (subErr || !subscription) {
      throw new AppError(subErr?.message || 'Failed to create initial subscription.', 400, 'ERR_SUB_CREATE');
    }

    const agentKey = generateAgentKey();
    const { data: shop, error: shopErr } = await supabase
      .from('tb_shops')
      .insert({
        vendor_id: vendor.id,
        shop_code: firstShopCode,
        shop_name: input.initial_shop.shop_name,
        qr_slug: firstQrSlug,
        agent_secret_hash: agentKey.hash,
        agent_key_prefix: agentKey.prefix,
        per_page_bw: input.initial_shop.per_page_bw,
        per_page_color: input.initial_shop.per_page_color
      })
      .select()
      .single();
    if (shopErr || !shop) {
      throw new AppError(shopErr?.message || 'Failed to create initial shop.', 400, 'ERR_SHOP_CREATE');
    }

    const { error: vuErr } = await supabase.from('tb_vendor_users').insert({
      vendor_id: vendor.id,
      auth_user_id: createdAuthUserId,
      role_id: ownerRole.id,
      default_shop_id: shop.id,
      full_name: input.owner_name,
      email: input.email,
      phone: input.phone ?? null,
      is_owner: true
    });
    if (vuErr) {
      throw new AppError(vuErr.message, 400, 'ERR_VENDOR_USER_CREATE');
    }

    sendEncryptedJson(res, 201, {
      ok: true,
      vendor,
      subscription,
      shop,
      oneTimeAgentSecret: agentKey.rawKey
    });
  } catch (err) {
    // Compensating rollback so failed partial onboarding leaves zero orphan records
    if (createdVendorId) {
      await supabase.from('tb_vendors').delete().eq('id', createdVendorId);
    }
    if (createdAuthUserId) {
      await supabase.auth.admin.deleteUser(createdAuthUserId);
    }
    next(err);
  }
});

const updateVendorSchema = z.object({
  business_name: z.string().min(2).max(120).optional(),
  owner_name: z.string().min(2).max(120).optional(),
  phone: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  current_plan_id: z.string().uuid().optional(),
  custom_max_shops: z.coerce.number().int().min(1).nullable().optional(),
  custom_monthly_fee: z.coerce.number().nonnegative().nullable().optional(),
  is_active: z.boolean().optional()
});

adminRouter.patch('/vendors/:id', async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const payload = updateVendorSchema.parse(req.body);
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tb_vendors')
      .update(payload)
      .eq('id', req.params.id)
      .select()
      .single();
    assertNoDbError(error, 'ERR_UPDATE_VENDOR');
    sendEncryptedJson(res, 200, { ok: true, vendor: data });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// 4. SHOPS (SEPARATE SCREEN FOR MULTI-BRANCH ADD, EDIT & AGENT KEY ROTATION)
// ----------------------------------------------------------------------------
const createShopSchema = z.object({
  vendor_id: z.string().uuid(),
  shop_code: z.string().min(2).max(40).optional(),
  shop_name: z.string().min(2).max(120),
  qr_slug: z.string().min(2).max(60).optional(),
  per_page_bw: z.coerce.number().nonnegative().default(5),
  per_page_color: z.coerce.number().nonnegative().default(20)
});

const updateShopSchema = z.object({
  shop_name: z.string().min(2).max(120).optional(),
  per_page_bw: z.coerce.number().nonnegative().optional(),
  per_page_color: z.coerce.number().nonnegative().optional(),
  is_active: z.boolean().optional()
});

adminRouter.get('/shops', async (_req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tb_shops')
      .select('*, tb_vendors(vendor_code, business_name)')
      .order('created_at', { ascending: false });
    assertNoDbError(error, 'ERR_FETCH_SHOPS');
    sendEncryptedJson(res, 200, { ok: true, shops: data });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/shops', async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const input = createShopSchema.parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data: vendorRow, error: vErr } = await supabase
      .from('tb_vendors')
      .select('vendor_code')
      .eq('id', input.vendor_id)
      .single();
    if (vErr || !vendorRow) {
      throw new AppError('Vendor not found.', 404, 'ERR_VENDOR_NOT_FOUND');
    }

    const { count: shopCount, error: sCountErr } = await supabase
      .from('tb_shops')
      .select('id', { count: 'exact', head: true })
      .eq('vendor_id', input.vendor_id);
    assertNoDbError(sCountErr, 'ERR_SHOP_COUNT');

    const shopCode = input.shop_code?.trim() || `${vendorRow.vendor_code}-${(shopCount ?? 0) + 1}`;
    const qrSlug = input.qr_slug?.trim() || `${makeSlug(input.shop_name)}-${shopCode.toLowerCase()}`;
    const agentKey = generateAgentKey();

    const { data, error } = await supabase
      .from('tb_shops')
      .insert({
        vendor_id: input.vendor_id,
        shop_code: shopCode,
        shop_name: input.shop_name,
        qr_slug: qrSlug,
        per_page_bw: input.per_page_bw,
        per_page_color: input.per_page_color,
        agent_secret_hash: agentKey.hash,
        agent_key_prefix: agentKey.prefix
      })
      .select()
      .single();
    assertNoDbError(error, 'ERR_CREATE_SHOP');
    sendEncryptedJson(res, 201, { ok: true, shop: data, oneTimeAgentSecret: agentKey.rawKey });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/shops/:id', async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const payload = updateShopSchema.parse(req.body);
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tb_shops')
      .update(payload)
      .eq('id', req.params.id)
      .select()
      .single();
    assertNoDbError(error, 'ERR_UPDATE_SHOP');
    sendEncryptedJson(res, 200, { ok: true, shop: data });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/shops/:id/rotate-agent-key', async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const agentKey = generateAgentKey();
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tb_shops')
      .update({
        agent_secret_hash: agentKey.hash,
        agent_key_prefix: agentKey.prefix
      })
      .eq('id', req.params.id)
      .select()
      .single();
    assertNoDbError(error, 'ERR_ROTATE_AGENT_KEY');
    sendEncryptedJson(res, 200, { ok: true, shop: data, oneTimeAgentSecret: agentKey.rawKey });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// 5. SUBSCRIPTIONS (SEPARATE MANUAL DATE & BILLING MANAGEMENT)
// ----------------------------------------------------------------------------
const createSubscriptionSchema = z.object({
  vendor_id: z.string().uuid(),
  plan_id: z.string().uuid(),
  billing_cycle_label: z.string().min(2),
  agreed_amount: z.coerce.number().nonnegative(),
  discount_amount: z.coerce.number().nonnegative().default(0),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  grace_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  status: z.enum(['ACTIVE', 'GRACE_PERIOD', 'SUSPENDED', 'EXPIRED', 'CANCELLED']).default('ACTIVE'),
  auto_lock_override: z.boolean().default(false),
  notes: z.string().nullable().optional()
});

adminRouter.get('/subscriptions', async (_req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tb_vendor_subscriptions')
      .select('*, tb_vendors(vendor_code, business_name), tb_platform_plans(plan_code, plan_name)')
      .order('end_date', { ascending: false });
    assertNoDbError(error, 'ERR_FETCH_SUBSCRIPTIONS');
    sendEncryptedJson(res, 200, { ok: true, subscriptions: data });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/subscriptions', async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const input = createSubscriptionSchema.parse(req.body);
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tb_vendor_subscriptions')
      .insert({ ...input, updated_by_admin_id: req.platformAdmin!.id })
      .select()
      .single();
    assertNoDbError(error, 'ERR_CREATE_SUBSCRIPTION');
    sendEncryptedJson(res, 201, { ok: true, subscription: data });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/subscriptions/:id', async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const payload = createSubscriptionSchema.partial().parse(req.body);
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tb_vendor_subscriptions')
      .update({ ...payload, updated_by_admin_id: req.platformAdmin!.id })
      .eq('id', req.params.id)
      .select()
      .single();
    assertNoDbError(error, 'ERR_UPDATE_SUBSCRIPTION');
    sendEncryptedJson(res, 200, { ok: true, subscription: data });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// 6. PLATFORM RECEIVING LEDGER (SEPARATE FROM VENDOR GL; PARTIAL/MULTI PAYMENTS)
// ----------------------------------------------------------------------------
const recordPaymentSchema = z.object({
  subscription_id: z.string().uuid(),
  amount: z.coerce.number().positive(),
  payment_method: z.enum(['CASH', 'BANK_TRANSFER', 'JAZZCASH', 'EASYPAISA', 'CARD', 'ADJUSTMENT']),
  payment_reference: z.string().nullable().optional(),
  notes: z.string().nullable().optional()
});

const reversePaymentSchema = z.object({
  reason: z.string().min(3, 'Reversal reason is required')
});

adminRouter.get('/receiving', async (_req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const supabase = getSupabaseAdmin();
    const [ledgerRes, paymentsRes] = await Promise.all([
      supabase.from('vw_platform_receiving_ledger').select('*').order('end_date', { ascending: false }),
      supabase
        .from('tb_platform_payments')
        .select('*, tb_vendors(vendor_code, business_name), tb_vendor_subscriptions(billing_cycle_label)')
        .order('received_at', { ascending: false })
        .limit(100)
    ]);

    assertNoDbError(ledgerRes.error, 'ERR_FETCH_RECEIVING_LEDGER');
    assertNoDbError(paymentsRes.error, 'ERR_FETCH_PLATFORM_PAYMENTS');

    sendEncryptedJson(res, 200, {
      ok: true,
      ledger: ledgerRes.data,
      payments: paymentsRes.data
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/receiving/payments', async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const input = recordPaymentSchema.parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data: sub, error: subErr } = await supabase
      .from('tb_vendor_subscriptions')
      .select('id, vendor_id')
      .eq('id', input.subscription_id)
      .single();
    if (subErr || !sub) {
      throw new AppError('Subscription not found.', 404, 'ERR_SUBSCRIPTION_NOT_FOUND');
    }

    const { count, error: cntErr } = await supabase
      .from('tb_platform_payments')
      .select('id', { count: 'exact', head: true });
    assertNoDbError(cntErr, 'ERR_PAYMENT_COUNT');

    const seq = String((count ?? 0) + 1).padStart(5, '0');
    const ym = new Date().toISOString().slice(0, 7).replace('-', '');
    const receiptNo = `PLT-RCV-${ym}-${seq}`;

    const { data: payment, error: insErr } = await supabase
      .from('tb_platform_payments')
      .insert({
        receipt_number: receiptNo,
        vendor_id: sub.vendor_id,
        subscription_id: sub.id,
        amount: input.amount,
        payment_method: input.payment_method,
        payment_reference: input.payment_reference ?? null,
        recorded_by_admin_id: req.platformAdmin!.id,
        notes: input.notes ?? null
      })
      .select()
      .single();
    assertNoDbError(insErr, 'ERR_RECORD_PLATFORM_PAYMENT');

    sendEncryptedJson(res, 201, { ok: true, payment });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/receiving/payments/:id/reverse', async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const input = reversePaymentSchema.parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data: orig, error: origErr } = await supabase
      .from('tb_platform_payments')
      .select('*')
      .eq('id', req.params.id)
      .single();
    if (origErr || !orig) {
      throw new AppError('Platform payment not found.', 404, 'ERR_PAYMENT_NOT_FOUND');
    }
    if (orig.is_reversed || orig.payment_method === 'REVERSAL') {
      throw new AppError('This payment has already been reversed.', 409, 'ERR_ALREADY_REVERSED');
    }

    const { count, error: cntErr } = await supabase
      .from('tb_platform_payments')
      .select('id', { count: 'exact', head: true });
    assertNoDbError(cntErr, 'ERR_PAYMENT_COUNT');

    const seq = String((count ?? 0) + 1).padStart(5, '0');
    const ym = new Date().toISOString().slice(0, 7).replace('-', '');
    const revNo = `PLT-REV-${ym}-${seq}`;

    const { data: reversal, error: revErr } = await supabase
      .from('tb_platform_payments')
      .insert({
        receipt_number: revNo,
        vendor_id: orig.vendor_id,
        subscription_id: orig.subscription_id,
        amount: -Math.abs(Number(orig.amount)),
        payment_method: 'REVERSAL',
        payment_reference: orig.receipt_number,
        recorded_by_admin_id: req.platformAdmin!.id,
        reversed_payment_id: orig.id,
        reversal_reason: input.reason,
        notes: `Reversal of ${orig.receipt_number}`
      })
      .select()
      .single();
    assertNoDbError(revErr, 'ERR_REVERSE_PLATFORM_PAYMENT');

    const { error: markErr } = await supabase
      .from('tb_platform_payments')
      .update({ is_reversed: true, reversal_reason: input.reason })
      .eq('id', orig.id);
    assertNoDbError(markErr, 'ERR_MARK_REVERSED');

    sendEncryptedJson(res, 201, { ok: true, reversal });
  } catch (err) {
    next(err);
  }
});
