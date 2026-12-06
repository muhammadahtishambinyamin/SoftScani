/**
 * Encrypted / Opaque Navigation Route Codec
 * Keeps Customer QR URLs (/?shopId=...) scannable while obfuscating internal Vendor (/v/:token)
 * and Super-Admin (/a/:token) paths so unauthorized users cannot guess portal endpoints.
 */

export type PortalScope = 'vendor' | 'admin';

export type VendorModuleRouteKey =
  | 'QUEUE_MONITOR'
  | 'QUEUE_HISTORY_12H'
  | 'PRINTER_MANAGEMENT'
  | 'PRICING_SETTINGS'
  | 'COA_MANAGEMENT'
  | 'VOUCHER_ENTRY'
  | 'ACCOUNT_MAPPING'
  | 'FINANCIAL_REPORTS'
  | 'USER_MANAGEMENT'
  | 'SHOP_BRANCH_SETTINGS';

export type AdminModuleRouteKey =
  | 'ADMIN_OVERVIEW'
  | 'ADMIN_VENDORS'
  | 'ADMIN_PLANS'
  | 'ADMIN_SUBSCRIPTIONS'
  | 'ADMIN_RECEIVING_LEDGER';

export type RouteKey = VendorModuleRouteKey | AdminModuleRouteKey;

const ROUTE_SALT = import.meta.env.VITE_ROUTE_SECRET ?? 'softscani-default-salt';

function xorCipher(input: string, secret: string): string {
  const out: number[] = [];
  for (let i = 0; i < input.length; i++) {
    out.push(input.charCodeAt(i) ^ secret.charCodeAt(i % secret.length));
  }
  const bytes = new Uint8Array(out);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function xorDecipher(token: string, secret: string): string | null {
  try {
    const padded = token.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((token.length + 3) % 4);
    const binary = atob(padded);
    let plain = '';
    for (let i = 0; i < binary.length; i++) {
      plain += String.fromCharCode(binary.charCodeAt(i) ^ secret.charCodeAt(i % secret.length));
    }
    return plain;
  } catch {
    return null;
  }
}

export function encodePortalRoute(scope: PortalScope, key: RouteKey): string {
  const token = xorCipher(`${scope}:${key}`, ROUTE_SALT);
  return scope === 'vendor' ? `/v/${token}` : `/a/${token}`;
}

export function decodePortalToken(expectedScope: PortalScope, token: string | undefined): RouteKey | null {
  if (!token) return null;
  const decoded = xorDecipher(token, ROUTE_SALT);
  if (!decoded) return null;
  const [scope, key] = decoded.split(':');
  if (scope !== expectedScope || !key) return null;
  return key as RouteKey;
}

export function encodeCustomerQrUrl(shopCode: string, origin = window.location.origin): string {
  const token = xorCipher(`qr:${shopCode}`, ROUTE_SALT);
  return `${origin}/?q=${encodeURIComponent(token)}`;
}

export function decodeCustomerQrToken(token: string | null): string | null {
  if (!token) return null;
  const decoded = xorDecipher(token, ROUTE_SALT);
  if (!decoded || !decoded.startsWith('qr:')) return null;
  return decoded.slice(3);
}
