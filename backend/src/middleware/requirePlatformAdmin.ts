import { NextFunction, Request, Response } from 'express';
import { getSupabaseAdmin } from '../config/supabase.js';
import { AppError } from './errorHandler.js';

export interface AuthenticatedPlatformAdmin {
  id: string;
  auth_user_id: string;
  full_name: string;
  email: string;
}

export interface AdminRequest extends Request {
  platformAdmin?: AuthenticatedPlatformAdmin;
}

export async function requirePlatformAdmin(
  req: AdminRequest,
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
        authError?.message || 'Invalid or expired session token.',
        401,
        'ERR_INVALID_SESSION'
      );
    }

    const { data: adminRow, error: adminError } = await supabase
      .from('tb_platform_admins')
      .select('id, auth_user_id, full_name, email, is_active')
      .eq('auth_user_id', userData.user.id)
      .single();

    if (adminError || !adminRow) {
      throw new AppError(
        'Authenticated user is not registered as a Platform Super-Admin.',
        403,
        'ERR_FORBIDDEN_NOT_ADMIN'
      );
    }

    if (!adminRow.is_active) {
      throw new AppError('Platform Super-Admin account is suspended.', 403, 'ERR_ADMIN_INACTIVE');
    }

    req.platformAdmin = {
      id: adminRow.id,
      auth_user_id: adminRow.auth_user_id,
      full_name: adminRow.full_name,
      email: adminRow.email
    };
    next();
  } catch (err) {
    next(err);
  }
}
