import crypto from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { AppError } from './errorHandler.js';

export interface EncryptedEnvelope {
  encrypted: boolean;
  iv: string;
  ciphertext: string;
  ts: number;
}

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

function deriveKey(): Buffer {
  return crypto.createHash('sha256').update(env.PAYLOAD_ENC_KEY, 'utf8').digest();
}

export function encryptResponseEnvelope<T>(payload: T): EncryptedEnvelope {
  const key = deriveKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    encrypted: true,
    iv: iv.toString('base64'),
    ciphertext: Buffer.concat([encrypted, authTag]).toString('base64'),
    ts: Date.now()
  };
}

export function sendEncryptedJson<T>(res: Response, statusCode: number, data: T): void {
  res.status(statusCode).json(encryptResponseEnvelope(data));
}

export function decryptPayloadMiddleware(req: Request, _res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || !req.body || Object.keys(req.body).length === 0) {
    next();
    return;
  }

  const body = req.body as Partial<EncryptedEnvelope>;
  if (!body.encrypted || !body.iv || !body.ciphertext || typeof body.ts !== 'number') {
    next(new AppError('Encrypted request envelope is required.', 400, 'ERR_ENCRYPTION_REQUIRED'));
    return;
  }

  if (Math.abs(Date.now() - body.ts) > MAX_CLOCK_SKEW_MS) {
    next(new AppError('Encrypted request envelope expired.', 401, 'ERR_ENVELOPE_EXPIRED'));
    return;
  }

  try {
    const key = deriveKey();
    const iv = Buffer.from(body.iv, 'base64');
    const combined = Buffer.from(body.ciphertext, 'base64');
    if (combined.length <= 16) {
      throw new Error('Ciphertext too short');
    }
    const authTag = combined.subarray(combined.length - 16);
    const encryptedData = combined.subarray(0, combined.length - 16);

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encryptedData), decipher.final()]);
    req.body = JSON.parse(decrypted.toString('utf8'));
    next();
  } catch (err) {
    console.error('Payload decryption error:', err);
    next(new AppError('Unable to decrypt request payload.', 400, 'ERR_DECRYPTION_FAILED'));
  }
}
