import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { getSupabaseAdmin } from '../config/supabase.js';
import { generateShopPngIcon } from '../lib/pngIcon.js';
import { sendEncryptedJson } from '../middleware/decryptPayload.js';
import { AppError } from '../middleware/errorHandler.js';

export const kioskRouter = Router();

// Dynamic Shop-Branded PNG App Icons (192x192 & 512x512 required for Android WebAPK Install)
kioskRouter.get('/icon.png', (req: Request, res: Response) => {
  const shopName = String(req.query.name || 'SoftScani').trim();
  const reqSize = Number(req.query.size) === 512 ? 512 : 192;
  const pngBuffer = generateShopPngIcon(shopName, reqSize);

  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.status(200).send(pngBuffer);
});

// Dynamic Shop-Branded SVG App Icon for PWA Home Screen installation
kioskRouter.get('/icon.svg', (req: Request, res: Response) => {
  const shopName = String(req.query.name || 'SoftScani').trim();
  const initials = shopName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('') || 'SS';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="96" fill="#0078D4"/>
  <rect x="36" y="36" width="440" height="440" rx="72" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="8"/>
  <text x="256" y="295" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="188" font-weight="700" fill="#FFFFFF">${initials}</text>
  <text x="256" y="420" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="44" font-weight="600" fill="rgba(255,255,255,0.88)">PRINT</text>
</svg>`;

  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.status(200).send(svg);
});

// Dynamic Per-Shop Web App Manifest with Web Share Target (allows sharing files directly from Phone Share Sheet)
kioskRouter.get('/manifest.webmanifest', (req: Request, res: Response) => {
  const shopName = String(req.query.name || 'SoftScani Print').trim().slice(0, 40);
  const qToken = req.query.q ? String(req.query.q) : '';
  const shopId = req.query.shopId ? String(req.query.shopId) : '';
  const appOrigin = req.query.origin ? String(req.query.origin).replace(/\/$/, '') : '';

  let pathAndQuery = '/';
  if (qToken) pathAndQuery = `/?q=${encodeURIComponent(qToken)}`;
  else if (shopId) pathAndQuery = `/?shopId=${encodeURIComponent(shopId)}`;

  const startUrl = appOrigin ? `${appOrigin}${pathAndQuery}` : pathAndQuery;
  const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const effectiveProto = forwardedProto || req.protocol;
  const baseUrl = `${effectiveProto}://${req.get('host')}`;
  const icon192 = `${baseUrl}/api/kiosk/icon.png?size=192&name=${encodeURIComponent(shopName)}`;
  const icon512 = `${baseUrl}/api/kiosk/icon.png?size=512&name=${encodeURIComponent(shopName)}`;

  const shareQuery = qToken
    ? `?q=${encodeURIComponent(qToken)}`
    : shopId
    ? `?shopId=${encodeURIComponent(shopId)}`
    : '';

  const manifest = {
    name: `${shopName} — Print`,
    short_name: shopName.slice(0, 14),
    description: `Instant contactless document & photo printing at ${shopName}`,
    start_url: startUrl,
    scope: appOrigin ? `${appOrigin}/` : '/',
    display: 'standalone',
    background_color: '#FAF9F8',
    theme_color: '#0078D4',
    icons: [
      {
        src: icon192,
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any'
      },
      {
        src: icon512,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any maskable'
      }
    ],
    share_target: {
      action: appOrigin ? `${appOrigin}/share-target${shareQuery}` : `/share-target${shareQuery}`,
      method: 'POST',
      enctype: 'multipart/form-data',
      params: {
        title: 'title',
        text: 'text',
        url: 'url',
        files: [
          {
            name: 'files',
            accept: [
              'image/*',
              'application/pdf',
              '.pdf',
              '.doc',
              '.docx',
              '.ppt',
              '.pptx',
              'application/msword',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'application/vnd.ms-powerpoint',
              'application/vnd.openxmlformats-officedocument.presentationml.presentation'
            ]
          }
        ]
      }
    }
  };

  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Cache-Control', 'no-cache');
  res.status(200).send(JSON.stringify(manifest, null, 2));
});

// Public Kiosk endpoints require encrypted request/response envelopes (via decryptPayloadMiddleware + sendEncryptedJson)
// and expose zero admin/vendor secrets.

kioskRouter.post('/shop-info', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { shopIdentifier } = z.object({ shopIdentifier: z.string().min(1) }).parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('pr_get_public_kiosk_shop', {
      p_shop_identifier: shopIdentifier
    });
    if (error) {
      throw new AppError(error.message, 400, 'ERR_KIOSK_SHOP_LOOKUP');
    }

    const shop = Array.isArray(data) ? data[0] : data;
    if (!shop) {
      throw new AppError('Shop QR code is invalid or shop no longer exists.', 404, 'ERR_SHOP_NOT_FOUND');
    }

    sendEncryptedJson(res, 200, { ok: true, shop });
  } catch (err) {
    next(err);
  }
});

const submitJobSchema = z.object({
  shop_id: z.string().uuid(),
  customer_name: z.string().max(60).nullable().optional(),
  total_pages: z.coerce.number().int().min(1).max(2000),
  color_pages: z.coerce.number().int().min(0).max(2000),
  copies: z.coerce.number().int().min(1).max(500),
  is_color: z.boolean(),
  is_duplex: z.boolean(),
  paper_size: z.string().min(2).max(20),
  page_orientation: z.enum(['AUTO', 'PORTRAIT', 'LANDSCAPE']).default('AUTO'),
  quality_preset: z
    .enum(['HIGH_PRINT', 'GRAYSCALE_ENHANCED', 'BW_SCAN_CONTRAST', 'ORIGINAL_MAX'])
    .default('HIGH_PRINT'),
  files: z
    .array(
      z.object({
        original_filename: z.string().min(1),
        source_format: z.enum(['PDF', 'DOCX', 'DOC', 'PPTX', 'PPT', 'IMAGE_JPEG', 'IMAGE_PNG', 'IMAGE_WEBP', 'OTHER']),
        stored_format: z.enum(['PDF', 'IMAGE_JPEG', 'IMAGE_PNG', 'DOCX', 'DOC', 'PPTX', 'PPT']),
        mime_type: z.string().min(1),
        file_size_bytes: z.coerce.number().int().positive(),
        page_count: z.coerce.number().int().min(1),
        dpi_quality: z.coerce.number().int().min(72).max(1200).default(300),
        layout_spec: z.record(z.unknown()).default({}),
        storage_path: z.string().min(3)
      })
    )
    .min(1)
});

kioskRouter.post('/jobs', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = submitJobSchema.parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('pr_submit_print_job', {
      p_shop_id: input.shop_id,
      p_customer_name: input.customer_name ?? null,
      p_total_pages: input.total_pages,
      p_color_pages: input.color_pages,
      p_copies: input.copies,
      p_is_color: input.is_color,
      p_is_duplex: input.is_duplex,
      p_paper_size: input.paper_size,
      p_page_orientation: input.page_orientation,
      p_quality_preset: input.quality_preset,
      p_files: input.files
    });

    if (error) {
      throw new AppError(error.message, 400, 'ERR_SUBMIT_JOB');
    }

    const created = Array.isArray(data) ? data[0] : data;
    if (!created) {
      throw new AppError('Print job creation returned empty result.', 500, 'ERR_SUBMIT_EMPTY');
    }

    sendEncryptedJson(res, 201, { ok: true, job: created });
  } catch (err) {
    next(err);
  }
});

kioskRouter.post('/job-status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = z
      .object({
        job_id: z.string().uuid(),
        tracking_secret: z.string().uuid()
      })
      .parse(req.body);
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('pr_get_customer_job_status', {
      p_job_id: input.job_id,
      p_tracking_secret: input.tracking_secret
    });
    if (error) {
      throw new AppError(error.message, 400, 'ERR_JOB_STATUS_FETCH');
    }

    const job = Array.isArray(data) ? data[0] : data;
    if (!job) {
      throw new AppError('Tracking session not found or expired.', 404, 'ERR_JOB_NOT_FOUND');
    }

    sendEncryptedJson(res, 200, { ok: true, job });
  } catch (err) {
    next(err);
  }
});
