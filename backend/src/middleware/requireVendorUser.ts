import { NextFunction, Request, Response } from 'express';
import { getSupabaseAdmin } from '../config/supabase.js';
import { AppError } from './errorHandler.js';

export type PermissionAction = 'view' | 'create' | 'edit' | 'delete' | 'approve' | 'reverse';

export interface ModulePermissionFlags {
  can_view: boolean;
  can_create: boolean;
  can_edit: boolean;
  can_delete: boolean;
  can_approve: boolean;
  can_reverse: boolean;
}

export interface AuthenticatedVendorUser {
  id: string;
  vendor_id: string;
  auth_user_id: string;
  role_id: string;
  role_name: string;
  full_name: string;
  email: string;
  is_owner: boolean;
  default_shop_id: string | null;
  default_cash_account_id: string | null;
  max_discount_percent: number;
  allowed_shop_ids: string[];
  permissions: Record<string, ModulePermissionFlags>;
}

export interface VendorRequest extends Request {
  vendorUser?: AuthenticatedVendorUser;
}

export async function requireVendorUser(
  req: VendorRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AppError('Missing bearer authentication token.', 401, 'ERR_UNAUTHORIZED');
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new AppError('Empty bearer authentication token.', 401, 'ERR_UNAUTHORIZED');
    }

    const supabase = getSupabaseAdmin();
    const { data: userData, error: authError } = await supabase.auth.getUser(token);
    if (authError || !userData.user) {
      throw new AppError(
        authError?.message || 'Invalid or expired vendor session token.',
        401,
        'ERR_INVALID_SESSION'
      );
    }

    const { data: vu, error: vuErr } = await supabase
      .from('tb_vendor_users')
      .select('*, tb_vendor_roles(role_name)')
      .eq('auth_user_id', userData.user.id)
      .single();

    if (vuErr || !vu) {
      throw new AppError(
        'Authenticated user is not registered as a SoftScani Vendor Portal user.',
        403,
        'ERR_FORBIDDEN_NOT_VENDOR_USER'
      );
    }

    if (!vu.is_active) {
      throw new AppError('Your vendor user account has been deactivated.', 403, 'ERR_USER_INACTIVE');
    }

    const { data: vendorRow, error: vErr } = await supabase
      .from('tb_vendors')
      .select('id, is_active')
      .eq('id', vu.vendor_id)
      .single();

    if (vErr || !vendorRow || !vendorRow.is_active) {
      throw new AppError('Vendor organization is inactive.', 403, 'ERR_VENDOR_INACTIVE');
    }

    const [modulesRes, rolePermsRes, overridesRes, shopAccessRes, allShopsRes] = await Promise.all([
      supabase.from('tb_system_modules').select('module_code'),
      supabase.from('tb_vendor_role_permissions').select('*').eq('role_id', vu.role_id),
      supabase.from('tb_vendor_user_permission_overrides').select('*').eq('vendor_user_id', vu.id),
      supabase.from('tb_vendor_user_shop_access').select('shop_id').eq('vendor_user_id', vu.id),
      supabase.from('tb_shops').select('id').eq('vendor_id', vu.vendor_id).eq('is_active', true)
    ]);

    if (modulesRes.error || rolePermsRes.error || overridesRes.error || shopAccessRes.error || allShopsRes.error) {
      throw new AppError('Failed to resolve vendor user permissions.', 500, 'ERR_RBAC_RESOLUTION');
    }

    const permissions: Record<string, ModulePermissionFlags> = {};
    const rolePermMap = new Map((rolePermsRes.data ?? []).map((r) => [r.module_code, r]));
    const overrideMap = new Map((overridesRes.data ?? []).map((o) => [o.module_code, o]));

    for (const mod of modulesRes.data ?? []) {
      if (vu.is_owner) {
        permissions[mod.module_code] = {
          can_view: true,
          can_create: true,
          can_edit: true,
          can_delete: true,
          can_approve: true,
          can_reverse: true
        };
      } else {
        const rp = rolePermMap.get(mod.module_code);
        const ov = overrideMap.get(mod.module_code);
        const canCreate = ov?.can_create ?? rp?.can_create ?? false;
        const canEdit = ov?.can_edit ?? rp?.can_edit ?? false;
        const canDelete = ov?.can_delete ?? rp?.can_delete ?? false;
        const canApprove = ov?.can_approve ?? rp?.can_approve ?? false;
        const canReverse = ov?.can_reverse ?? rp?.can_reverse ?? false;
        const rawCanView = ov?.can_view ?? rp?.can_view ?? false;
        const impliedView =
          ov?.can_view === false ? false : rawCanView || canCreate || canEdit || canDelete || canApprove || canReverse;
        permissions[mod.module_code] = {
          can_view: impliedView,
          can_create: canCreate,
          can_edit: canEdit,
          can_delete: canDelete,
          can_approve: canApprove,
          can_reverse: canReverse
        };
      }
    }

    const allShopIds = (allShopsRes.data ?? []).map((s) => s.id as string);
    const restrictedIds = (shopAccessRes.data ?? []).map((s) => s.shop_id as string);
    const allowedShopIds = vu.is_owner
      ? allShopIds
      : restrictedIds.length > 0
        ? allShopIds.filter((id) => restrictedIds.includes(id))
        : vu.default_shop_id && allShopIds.includes(vu.default_shop_id)
          ? [vu.default_shop_id]
          : [];

    req.vendorUser = {
      id: vu.id,
      vendor_id: vu.vendor_id,
      auth_user_id: vu.auth_user_id,
      role_id: vu.role_id,
      role_name: (vu.tb_vendor_roles as { role_name?: string } | null)?.role_name ?? 'Staff',
      full_name: vu.full_name,
      email: vu.email,
      is_owner: vu.is_owner,
      default_shop_id: vu.default_shop_id,
      default_cash_account_id: vu.default_cash_account_id,
      max_discount_percent: Number(vu.max_discount_percent ?? 100),
      allowed_shop_ids: allowedShopIds,
      permissions
    };

    next();
  } catch (err) {
    next(err);
  }
}

export function assertVendorPermission(
  req: VendorRequest,
  moduleCode: string,
  action: PermissionAction
): AuthenticatedVendorUser {
  const user = req.vendorUser;
  if (!user) {
    throw new AppError('Vendor session missing.', 401, 'ERR_UNAUTHORIZED');
  }

  if (user.is_owner) return user;

  const mod = user.permissions[moduleCode];
  const allowed =
    mod &&
    ((action === 'view' && mod.can_view) ||
      (action === 'create' && mod.can_create) ||
      (action === 'edit' && mod.can_edit) ||
      (action === 'delete' && mod.can_delete) ||
      (action === 'approve' && mod.can_approve) ||
      (action === 'reverse' && mod.can_reverse));

  if (!allowed) {
    throw new AppError(
      `Permission denied: missing ${action.toUpperCase()} right for module ${moduleCode}.`,
      403,
      'ERR_PERMISSION_DENIED'
    );
  }

  return user;
}

export function assertVendorShopAccess(req: VendorRequest, shopId: string): void {
  const user = req.vendorUser;
  if (!user) {
    throw new AppError('Vendor session missing.', 401, 'ERR_UNAUTHORIZED');
  }
  if (!user.allowed_shop_ids.includes(shopId)) {
    throw new AppError('You do not have access to this shop branch.', 403, 'ERR_SHOP_ACCESS_DENIED');
  }
}
