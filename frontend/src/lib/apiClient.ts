import { decryptResponseEnvelope, EncryptedEnvelope, encryptRequestEnvelope } from './crypto';

export interface ApiErrorShape {
  ok: false;
  code: string;
  message: string;
}

export class ApiClientError extends Error {
  public readonly code: string;
  public readonly status: number;

  constructor(message: string, code = 'ERR_API', status = 500) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const BACKEND_URL = (import.meta.env.VITE_BACKEND_URL ?? '').replace(/\/$/, '');

export function getBackendBaseUrl(): string {
  // In Vite dev (including HTTPS LAN IP mobile testing), route through same-origin Vite proxy
  if (import.meta.env.DEV) {
    return '';
  }
  if (!BACKEND_URL) {
    throw new ApiClientError('Missing VITE_BACKEND_URL in frontend/.env.', 'ERR_CONFIG_MISSING', 500);
  }
  return BACKEND_URL;
}

function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<EncryptedEnvelope>;
  return v.encrypted === true && typeof v.iv === 'string' && typeof v.ciphertext === 'string';
}

export async function apiRequest<TResponse, TBody = unknown>(
  path: string,
  options: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: TBody; token?: string } = {}
): Promise<TResponse> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };

  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const serializedBody =
    options.body !== undefined ? JSON.stringify(await encryptRequestEnvelope(options.body)) : undefined;

  const response = await fetch(`${getBackendBaseUrl()}${path}`, {
    method,
    headers,
    body: serializedBody
  });

  const rawJson: unknown = await response.json().catch(() => {
    throw new ApiClientError(
      `Invalid non-JSON response received from backend (HTTP ${response.status}).`,
      'ERR_INVALID_RESPONSE',
      response.status
    );
  });

  if (!response.ok) {
    const errPayload = rawJson as Partial<ApiErrorShape>;
    throw new ApiClientError(
      errPayload.message || `Request failed with HTTP ${response.status}`,
      errPayload.code || 'ERR_HTTP',
      response.status
    );
  }

  if (isEncryptedEnvelope(rawJson)) {
    return decryptResponseEnvelope<TResponse>(rawJson);
  }

  return rawJson as TResponse;
}
