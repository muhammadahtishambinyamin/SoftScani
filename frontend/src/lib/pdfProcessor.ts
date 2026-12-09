import { PDFDocument } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export type ImageFilterMode =
  | 'ORIGINAL'
  | 'LIGHTEN'
  | 'MAGIC_COLOR'
  | 'GRAYSCALE'
  | 'BW_CONTRAST';

export interface ScannedPageItem {
  id: string;
  name: string;
  previewUrl: string;
  sourceBlob: Blob;
  rotation: 0 | 90 | 180 | 270;
  filter: ImageFilterMode;
  brightness: number; // 100 = default
  contrast: number;   // 100 = default
}

export interface NormalizedCropRect {
  x: number;      // 0..1
  y: number;      // 0..1
  width: number;  // 0..1
  height: number; // 0..1
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode image for print processing.'));
    img.src = src;
  });
}

export function buildCanvasFilterCss(
  filter: ImageFilterMode,
  brightness: number,
  contrast: number
): string {
  const bScale = brightness / 100;
  const cScale = contrast / 100;

  switch (filter) {
    case 'LIGHTEN':
      return `brightness(${Math.round(122 * bScale)}%) contrast(${Math.round(108 * cScale)}%)`;
    case 'MAGIC_COLOR':
      return `brightness(${Math.round(116 * bScale)}%) contrast(${Math.round(140 * cScale)}%) saturate(135%)`;
    case 'GRAYSCALE':
      return `grayscale(100%) brightness(${brightness}%) contrast(${Math.round(112 * cScale)}%)`;
    case 'BW_CONTRAST':
      return `grayscale(100%) contrast(${Math.round(178 * cScale)}%) brightness(${Math.round(115 * bScale)}%)`;
    case 'ORIGINAL':
    default:
      return `brightness(${brightness}%) contrast(${contrast}%)`;
  }
}

export async function bakeImageRotation(
  srcUrl: string,
  rotation: 0 | 90 | 180 | 270
): Promise<{ url: string; blob: Blob }> {
  const img = await loadImageElement(srcUrl);
  const rotated = rotation === 90 || rotation === 270;
  const w = img.naturalWidth;
  const h = img.naturalHeight;

  const canvas = document.createElement('canvas');
  canvas.width = rotated ? h : w;
  canvas.height = rotated ? w : h;

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Browser Canvas 2D context unavailable.');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(img, -w / 2, -h / 2, w, h);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to rotate image bytes.'))),
      'image/jpeg',
      0.94
    );
  });

  return { url: URL.createObjectURL(blob), blob };
}

export async function cropNormalizedImage(
  srcUrl: string,
  rect: NormalizedCropRect
): Promise<{ url: string; blob: Blob }> {
  const img = await loadImageElement(srcUrl);
  const sx = Math.max(0, Math.round(rect.x * img.naturalWidth));
  const sy = Math.max(0, Math.round(rect.y * img.naturalHeight));
  const sw = Math.max(20, Math.min(img.naturalWidth - sx, Math.round(rect.width * img.naturalWidth)));
  const sh = Math.max(20, Math.min(img.naturalHeight - sy, Math.round(rect.height * img.naturalHeight)));

  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Browser Canvas 2D context unavailable.');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, sw, sh);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to export cropped image.'))),
      'image/jpeg',
      0.94
    );
  });

  return { url: URL.createObjectURL(blob), blob };
}

/**
 * Fast client-side CamScanner-style Auto-Crop bounding box detector.
 * Returns normalized 0..1 coordinates for direct mapping on any mobile viewport.
 */
export async function detectDocumentCropBox(srcUrl: string): Promise<NormalizedCropRect> {
  const img = await loadImageElement(srcUrl);
  const natW = img.naturalWidth;
  const natH = img.naturalHeight;

  const sampleMax = 320;
  const scale = Math.min(1, sampleMax / Math.max(natW, natH));
  const sw = Math.max(24, Math.round(natW * scale));
  const sh = Math.max(24, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { x: 0.04, y: 0.04, width: 0.92, height: 0.92 };
  }

  ctx.drawImage(img, 0, 0, sw, sh);
  const data = ctx.getImageData(0, 0, sw, sh).data;

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      if (x < 2 || x >= sw - 2 || y < 2 || y >= sh - 2) {
        const idx = (y * sw + x) * 4;
        rSum += data[idx];
        gSum += data[idx + 1];
        bSum += data[idx + 2];
        count++;
      }
    }
  }
  const bgR = rSum / Math.max(1, count);
  const bgG = gSum / Math.max(1, count);
  const bgB = bSum / Math.max(1, count);
  const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

  let minX = sw;
  let minY = sh;
  let maxX = 0;
  let maxY = 0;
  let hitCount = 0;

  for (let y = 2; y < sh - 2; y++) {
    for (let x = 2; x < sw - 2; x++) {
      const idx = (y * sw + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const colorDist = Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB);
      if (lum > bgLum + 26 || colorDist > 68) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        hitCount++;
      }
    }
  }

  const areaRatio = ((maxX - minX) * (maxY - minY)) / (sw * sh);
  if (hitCount < 40 || areaRatio < 0.15 || maxX <= minX || maxY <= minY) {
    return { x: 0.04, y: 0.04, width: 0.92, height: 0.92 };
  }

  const pad = 4;
  const nx = Math.max(0, (minX - pad) / sw);
  const ny = Math.max(0, (minY - pad) / sh);
  const nw = Math.min(1 - nx, (maxX - minX + pad * 2) / sw);
  const nh = Math.min(1 - ny, (maxY - minY + pad * 2) / sh);

  return {
    x: nx,
    y: ny,
    width: Math.max(0.15, nw),
    height: Math.max(0.15, nh)
  };
}

/**
 * Renders every page of a multi-page PDF into editable studio pages
 * so customers can crop, rotate, delete, or apply scan filters per page on mobile!
 */
export async function renderPdfFileToScannedPages(
  file: File,
  createId: () => string
): Promise<ScannedPageItem[]> {
  const bytes = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(bytes) });
  const pdf = await loadingTask.promise;

  if (pdf.numPages <= 0) {
    throw new Error('Uploaded PDF has zero pages.');
  }

  const items: ScannedPageItem[] = [];
  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const viewport = page.getViewport({ scale: 2.0 });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Browser Canvas 2D context unavailable.');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport }).promise;

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error(`Failed to render PDF page ${pageNum}`))),
        'image/jpeg',
        0.92
      );
    });

    items.push({
      id: createId(),
      name: `${file.name} (Page ${pageNum})`,
      previewUrl: URL.createObjectURL(blob),
      sourceBlob: blob,
      rotation: 0,
      filter: 'ORIGINAL',
      brightness: 100,
      contrast: 100
    });
  }

  return items;
}

export async function renderFilteredImageBlob(page: ScannedPageItem): Promise<Blob> {
  const img = await loadImageElement(page.previewUrl);
  const rotated = page.rotation === 90 || page.rotation === 270;
  const maxDim = 2200;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));

  const drawW = Math.round(img.naturalWidth * scale);
  const drawH = Math.round(img.naturalHeight * scale);

  const canvas = document.createElement('canvas');
  canvas.width = rotated ? drawH : drawW;
  canvas.height = rotated ? drawW : drawH;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser Canvas 2D context unavailable.');
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.filter = buildCanvasFilterCss(page.filter, page.brightness, page.contrast);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((page.rotation * Math.PI) / 180);
  ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to export processed image bytes.'));
          return;
        }
        resolve(blob);
      },
      'image/jpeg',
      0.9
    );
  });
}

export async function compileImagesToPdf(pages: ScannedPageItem[]): Promise<Blob> {
  if (pages.length === 0) {
    throw new Error('Add at least one page before compiling PDF.');
  }

  const pdfDoc = await PDFDocument.create();
  for (const pageItem of pages) {
    const jpegBlob = await renderFilteredImageBlob(pageItem);
    const jpegBytes = await jpegBlob.arrayBuffer();
    const embedded = await pdfDoc.embedJpg(jpegBytes);
    const pdfPage = pdfDoc.addPage([embedded.width, embedded.height]);
    pdfPage.drawImage(embedded, {
      x: 0,
      y: 0,
      width: embedded.width,
      height: embedded.height
    });
  }

  const pdfBytes = await pdfDoc.save();
  return new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
}

export async function tagPdfWithJobId(pdfBlob: Blob, jobId: string): Promise<Blob> {
  try {
    const bytes = await pdfBlob.arrayBuffer();
    const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const existing = pdfDoc.getKeywords() || '';
    const marker = `softscani_job:${jobId}`;
    pdfDoc.setKeywords([existing, marker].filter(Boolean));
    const saved = await pdfDoc.save();
    return new Blob([new Uint8Array(saved)], { type: 'application/pdf' });
  } catch {
    return pdfBlob;
  }
}

export async function extractJobIdFromPdfFile(file: File): Promise<string | null> {
  try {
    const bytes = await file.arrayBuffer();
    const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const kw = pdfDoc.getKeywords() || '';
    const match = /softscani_job:([0-9a-f-]{36})/i.exec(kw);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export async function countPdfFilePages(file: File): Promise<number> {
  try {
    const bytes = await file.arrayBuffer();
    const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    return Math.max(1, pdfDoc.getPageCount());
  } catch {
    return 1;
  }
}

export interface IdCardDuplexSlot {
  frontJpegBlob: Blob;
  backJpegBlob: Blob;
  copies: number;
}

/**
 * Generates an ISO/IEC 7810 ID-1 (85.6 mm x 54 mm) 2x4 duplex A4 PDF:
 * - Page 1: Front faces (2 columns x 4 rows, 14 mm L/R margin, 10.8 mm gutter, 15 mm top/bottom margin, 17 mm row gap)
 * - Page 2: Back faces mirrored horizontally (Col 0 <-> Col 1) so long-edge duplex prints back-to-back accurately.
 */
export async function compileIdCardDuplexPdf(cards: IdCardDuplexSlot[]): Promise<Blob> {
  const expanded: Array<{ front: Blob; back: Blob }> = [];
  for (const item of cards) {
    const count = Math.max(1, Math.min(32, item.copies));
    for (let i = 0; i < count; i++) {
      expanded.push({ front: item.frontJpegBlob, back: item.backJpegBlob });
    }
  }
  if (expanded.length === 0) {
    throw new Error('Add at least one Front/Back ID Card pair before compiling.');
  }

  const MM = 72 / 25.4;
  const pageW = 210 * MM; // 595.28 pt
  const pageH = 297 * MM; // 841.89 pt
  const cardW = 85.6 * MM;
  const cardH = 54 * MM;
  const marginX = 14 * MM;
  const gapX = 10.8 * MM;
  const marginY = 15 * MM;
  const gapY = 17 * MM;

  const pdfDoc = await PDFDocument.create();

  for (let offset = 0; offset < expanded.length; offset += 8) {
    const batch = expanded.slice(offset, offset + 8);
    const frontPage = pdfDoc.addPage([pageW, pageH]);
    const backPage = pdfDoc.addPage([pageW, pageH]);

    for (let idx = 0; idx < batch.length; idx++) {
      const col = idx % 2;
      const row = Math.floor(idx / 2);

      const xFront = marginX + col * (cardW + gapX);
      const yPos = pageH - marginY - (row + 1) * cardH - row * gapY;
      // Symmetric long-edge flip mirror: Left col (0) <-> Right col (1)
      const xBack = pageW - xFront - cardW;

      const fImg = await pdfDoc.embedJpg(await batch[idx].front.arrayBuffer());
      frontPage.drawImage(fImg, { x: xFront, y: yPos, width: cardW, height: cardH });

      const bImg = await pdfDoc.embedJpg(await batch[idx].back.arrayBuffer());
      backPage.drawImage(bImg, { x: xBack, y: yPos, width: cardW, height: cardH });
    }
  }

  const pdfBytes = await pdfDoc.save();
  return new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
}
