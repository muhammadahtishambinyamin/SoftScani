import { useEffect, useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faCheck,
  faIdCard,
  faPlus,
  faRotateRight,
  faSpinner,
  faTrash,
  faUpload
} from '@fortawesome/free-solid-svg-icons';
import { ErrorAlertBanner } from '../../components/templates/ErrorAlertBanner';
import { ModalTemplate } from '../../components/templates/ModalTemplate';
import { generateUuid } from '../../lib/crypto';
import {
  buildCanvasFilterCss,
  compileIdCardDuplexPdf,
  IdCardDuplexSlot,
  ImageFilterMode,
  renderPdfFileToScannedPages
} from '../../lib/pdfProcessor';
import { VendorShop } from './types';

interface CardFaceTransform {
  srcUrl: string;
  zoom: number;
  offsetX: number;
  offsetY: number;
  rotation: number;
  filter: ImageFilterMode;
}

interface CardPairDraft {
  id: string;
  label: string;
  copies: number;
  front: CardFaceTransform | null;
  back: CardFaceTransform | null;
}

function emptyFace(srcUrl = ''): CardFaceTransform {
  return {
    srcUrl,
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
    rotation: 0,
    filter: 'ORIGINAL'
  };
}

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load card side image.'));
    img.src = src;
  });
}

// Renders a single 85.6 mm x 54 mm bank-card face at ~300 DPI (1011 x 638 px) with pan/zoom/rotate/filter
async function renderCardFaceJpeg(face: CardFaceTransform): Promise<Blob> {
  const img = await loadImg(face.srcUrl);
  const w = 1011;
  const h = 638;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable.');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  const rotatedSwap = Math.abs(face.rotation % 180) === 90;
  const iw = rotatedSwap ? img.naturalHeight : img.naturalWidth;
  const ih = rotatedSwap ? img.naturalWidth : img.naturalHeight;
  const baseScale = Math.max(w / iw, h / ih);
  const scale = baseScale * Math.max(0.4, Math.min(4, face.zoom));

  ctx.save();
  ctx.filter = buildCanvasFilterCss(face.filter, 100, 100);
  ctx.translate(w / 2 + (face.offsetX / 100) * w, h / 2 + (face.offsetY / 100) * h);
  ctx.rotate((face.rotation * Math.PI) / 180);
  ctx.scale(scale, scale);
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  ctx.restore();

  // Subtle dashed border for clean scissor trimming
  ctx.strokeStyle = '#D0D7DE';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, w - 2, h - 2);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Card render failed.'))),
      'image/jpeg',
      0.93
    );
  });
}

interface IdCardStudioModalProps {
  open: boolean;
  title: string;
  shop?: VendorShop;
  initialSideUrls?: string[];
  onClose: () => void;
  onCompileAndApply: (pdfBlob: Blob, totalPages: number, suggestedColor: boolean) => Promise<void>;
}

export function IdCardStudioModal({
  open,
  title,
  shop,
  initialSideUrls = [],
  onClose,
  onCompileAndApply
}: IdCardStudioModalProps) {
  const [pairs, setPairs] = useState<CardPairDraft[]>([]);
  const [activePairIdx, setActivePairIdx] = useState(0);
  const [activeSide, setActiveSide] = useState<'front' | 'back'>('front');
  const [isColor, setIsColor] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setPairs([
      {
        id: generateUuid(),
        label: 'Card #1',
        copies: 8,
        front: initialSideUrls[0] ? emptyFace(initialSideUrls[0]) : null,
        back: initialSideUrls[1] ? emptyFace(initialSideUrls[1]) : null
      }
    ]);
    setActivePairIdx(0);
    setActiveSide('front');
  }, [open, initialSideUrls]);

  const activePair = pairs[activePairIdx] ?? null;
  const activeFace = activePair ? activePair[activeSide] : null;

  function patchActiveFace(patch: Partial<CardFaceTransform>) {
    if (!activePair || !activeFace) return;
    setPairs((prev) =>
      prev.map((p, i) =>
        i === activePairIdx ? { ...p, [activeSide]: { ...activeFace, ...patch } } : p
      )
    );
  }

  async function handlePickFaceFile(side: 'front' | 'back', file: File) {
    setErr(null);
    try {
      let url: string;
      if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
        const rendered = await renderPdfFileToScannedPages(file, generateUuid);
        url = rendered[0].previewUrl;
      } else {
        url = URL.createObjectURL(file);
      }
      setPairs((prev) =>
        prev.map((p, i) => (i === activePairIdx ? { ...p, [side]: emptyFace(url) } : p))
      );
      setActiveSide(side);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to load selected file.');
    }
  }

  async function handleSaveSheet() {
    setErr(null);
    if (pairs.some((p) => !p.front || !p.back)) {
      setErr('Every ID Card entry needs both a Front and Back side image assigned.');
      return;
    }

    setSaving(true);
    try {
      const slots: IdCardDuplexSlot[] = [];
      for (const p of pairs) {
        const frontJpegBlob = await renderCardFaceJpeg(p.front!);
        const backJpegBlob = await renderCardFaceJpeg(p.back!);
        slots.push({ frontJpegBlob, backJpegBlob, copies: p.copies });
      }
      const totalCards = pairs.reduce((s, p) => s + Math.max(1, p.copies), 0);
      const a4PagePairs = Math.max(1, Math.ceil(totalCards / 8));
      const totalPages = a4PagePairs * 2; // Each duplex sheet = Front A4 + Mirrored Back A4

      const pdfBlob = await compileIdCardDuplexPdf(slots);
      await onCompileAndApply(pdfBlob, totalPages, isColor);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to compile ID Card duplex PDF.');
    } finally {
      setSaving(false);
    }
  }

  const totalCardsPlanned = pairs.reduce((s, p) => s + Math.max(1, p.copies), 0);
  const a4DuplexSheets = Math.max(1, Math.ceil(totalCardsPlanned / 8));
  const totalPrintedSides = a4DuplexSheets * 2;

  const perSideRate = (() => {
    if (!shop) return 0;
    if (isColor) {
      if (shop.per_page_color_duplex !== null && shop.per_page_color_duplex !== undefined) {
        return Number(shop.per_page_color_duplex);
      }
      return Number(shop.per_page_color) * (1 - Number(shop.duplex_discount_percent || 0) / 100);
    }
    if (shop.per_page_bw_duplex !== null && shop.per_page_bw_duplex !== undefined) {
      return Number(shop.per_page_bw_duplex);
    }
    return Number(shop.per_page_bw) * (1 - Number(shop.duplex_discount_percent || 0) / 100);
  })();
  const estimatedDuplexPrice = Number((totalPrintedSides * perSideRate).toFixed(2));

  return (
    <ModalTemplate open={open} title={title} onClose={onClose} maxWidthClass="max-w-4xl">
      <div className="space-y-4 text-xs">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />

        <div className="p-2.5 bg-dynamics-rail rounded-dynamics space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong>Bank-Card Standard (85.6 × 54 mm)</strong> · 2 cols × 4 rows ={' '}
              <strong>8 ID cards per duplex A4 sheet</strong> (default copies = 8 fills full sheet).
            </div>
            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5 font-semibold">
                <input type="checkbox" checked={isColor} onChange={(e) => setIsColor(e.target.checked)} />
                <span>Color Print</span>
              </label>
              <span className="px-2 py-0.5 bg-dynamics-blueLight text-dynamics-blueDark rounded-dynamics font-semibold">
                {totalCardsPlanned} card(s) → {a4DuplexSheets} A4 sheet(s) ({totalPrintedSides} sides)
              </span>
            </div>
          </div>
          {shop && (
            <div className="p-2 bg-white border border-dynamics-border rounded-dynamics flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
              <span>
                <strong>Price Breakdown:</strong> {totalPrintedSides} printed side(s) (Front + Mirrored Back) ×{' '}
                <strong>Rs. {perSideRate.toFixed(2)}/side</strong> ({isColor ? 'Color Duplex' : 'B&W Duplex'})
              </span>
              <span className="text-sm font-bold text-dynamics-blueDark">
                Total: Rs. {estimatedDuplexPrice.toFixed(2)}
              </span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Card Pair List */}
          <div className="space-y-2 border border-dynamics-border rounded-dynamics p-3 bg-white">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-dynamics-text">Card Pairs</span>
              <button
                type="button"
                onClick={() => {
                  setPairs((prev) => [
                    ...prev,
                    { id: generateUuid(), label: `Card #${prev.length + 1}`, copies: 1, front: null, back: null }
                  ]);
                  setActivePairIdx(pairs.length);
                }}
                className="dynamics-btn-secondary py-1 px-2 text-[11px]"
              >
                <FontAwesomeIcon icon={faPlus} /> Add Card
              </button>
            </div>

            {pairs.map((p, idx) => (
              <div
                key={p.id}
                onClick={() => setActivePairIdx(idx)}
                className={`p-2 rounded-dynamics border cursor-pointer space-y-1.5 ${
                  idx === activePairIdx ? 'border-dynamics-blue bg-dynamics-blueLight/20' : 'border-dynamics-border'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold">
                    <FontAwesomeIcon icon={faIdCard} className="mr-1 text-dynamics-blue" />
                    {p.label}
                  </span>
                  {pairs.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPairs((prev) => prev.filter((_, i) => i !== idx));
                        setActivePairIdx(0);
                      }}
                      className="text-dynamics-danger hover:underline"
                    >
                      <FontAwesomeIcon icon={faTrash} />
                    </button>
                  )}
                </div>
                <div className="flex items-center justify-between gap-1.5">
                  <span>Copies:</span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={1}
                      max={32}
                      value={p.copies}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        const val = Math.max(1, Math.min(32, Number(e.target.value) || 1));
                        setPairs((prev) => prev.map((x, i) => (i === idx ? { ...x, copies: val } : x)));
                      }}
                      className="dynamics-input w-14 py-0.5 px-1.5 text-center"
                    />
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPairs((prev) => prev.map((x, i) => (i === idx ? { ...x, copies: 8 } : x)));
                      }}
                      className="dynamics-btn-secondary py-0.5 px-1.5 text-[10px]"
                      title="Fill 8 cards (1 full A4 sheet)"
                    >
                      8x
                    </button>
                  </div>
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setActivePairIdx(idx);
                      setActiveSide('front');
                    }}
                    className={`flex-1 py-1 rounded-dynamics border text-[11px] font-medium ${
                      idx === activePairIdx && activeSide === 'front'
                        ? 'bg-dynamics-blue text-white border-dynamics-blue'
                        : 'bg-dynamics-rail border-dynamics-border'
                    }`}
                  >
                    Front {p.front ? '✓' : '—'}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setActivePairIdx(idx);
                      setActiveSide('back');
                    }}
                    className={`flex-1 py-1 rounded-dynamics border text-[11px] font-medium ${
                      idx === activePairIdx && activeSide === 'back'
                        ? 'bg-dynamics-blue text-white border-dynamics-blue'
                        : 'bg-dynamics-rail border-dynamics-border'
                    }`}
                  >
                    Back {p.back ? '✓' : '—'}
                  </button>
                </div>
              </div>
            ))}

            {initialSideUrls.length > 0 && activePair && (
              <div className="pt-2 border-t border-dynamics-border space-y-1">
                <div className="text-[11px] font-semibold text-dynamics-textMuted">Quick Pick from Uploaded Pages:</div>
                <div className="flex flex-wrap gap-1">
                  {initialSideUrls.map((u, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() =>
                        setPairs((prev) =>
                          prev.map((p, idx) => (idx === activePairIdx ? { ...p, [activeSide]: emptyFace(u) } : p))
                        )
                      }
                      className="dynamics-btn-secondary py-0.5 px-2 text-[11px]"
                    >
                      Use Page {i + 1} as {activeSide.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Locked 85.6 : 54 Frame Adjuster */}
          <div className="lg:col-span-2 border border-dynamics-border rounded-dynamics p-3 bg-white space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold">
                {activePair?.label ?? 'Card'} — <span className="uppercase text-dynamics-blue">{activeSide} Side</span> (85.6 × 54 mm Frame)
              </div>
              <label className="dynamics-btn-secondary py-1 px-2.5 cursor-pointer text-[11px]">
                <FontAwesomeIcon icon={faUpload} /> Upload {activeSide === 'front' ? 'Front' : 'Back'} Image/PDF
                <input
                  type="file"
                  accept="image/*,application/pdf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handlePickFaceFile(activeSide, f);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>

            {/* Aspect-ratio 85.6 / 54 live preview frame */}
            <div className="w-full max-w-[440px] mx-auto aspect-[85.6/54] border-2 border-dashed border-dynamics-blue rounded-md overflow-hidden bg-gray-100 relative flex items-center justify-center">
              {activeFace ? (
                <img
                  src={activeFace.srcUrl}
                  alt={`${activeSide} card`}
                  style={{
                    transform: `translate(${activeFace.offsetX}%, ${activeFace.offsetY}%) scale(${activeFace.zoom}) rotate(${activeFace.rotation}deg)`,
                    filter: buildCanvasFilterCss(activeFace.filter, 100, 100),
                    maxWidth: '100%',
                    maxHeight: '100%',
                    objectFit: 'cover'
                  }}
                />
              ) : (
                <span className="text-dynamics-textMuted">Pick or upload {activeSide} side image above</span>
              )}
            </div>

            {activeFace && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                <div>
                  <label className="block text-[11px] font-medium">Zoom ({activeFace.zoom.toFixed(2)}×)</label>
                  <input
                    type="range"
                    min={0.5}
                    max={3}
                    step={0.05}
                    value={activeFace.zoom}
                    onChange={(e) => patchActiveFace({ zoom: Number(e.target.value) })}
                    className="w-full"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium">Move Left/Right</label>
                  <input
                    type="range"
                    min={-50}
                    max={50}
                    step={1}
                    value={activeFace.offsetX}
                    onChange={(e) => patchActiveFace({ offsetX: Number(e.target.value) })}
                    className="w-full"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium">Move Up/Down</label>
                  <input
                    type="range"
                    min={-50}
                    max={50}
                    step={1}
                    value={activeFace.offsetY}
                    onChange={(e) => patchActiveFace({ offsetY: Number(e.target.value) })}
                    className="w-full"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <button
                    type="button"
                    onClick={() => patchActiveFace({ rotation: (activeFace.rotation + 90) % 360 })}
                    className="dynamics-btn-secondary py-1 text-[11px] justify-center"
                  >
                    <FontAwesomeIcon icon={faRotateRight} /> Rotate 90°
                  </button>
                  <select
                    className="dynamics-input py-1 text-[11px]"
                    value={activeFace.filter}
                    onChange={(e) => patchActiveFace({ filter: e.target.value as ImageFilterMode })}
                  >
                    <option value="ORIGINAL">Original</option>
                    <option value="MAGIC_COLOR">Magic Color</option>
                    <option value="LIGHTEN">Brighten</option>
                    <option value="BW_CONTRAST">Crisp B&amp;W ID</option>
                  </select>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="button" disabled={saving} onClick={() => void handleSaveSheet()} className="dynamics-btn-primary">
            <FontAwesomeIcon icon={saving ? faSpinner : faCheck} spin={saving} />
            <span>{saving ? 'Compiling 300 DPI Duplex PDF...' : 'Apply ID Card Duplex PDF & Ready to Print'}</span>
          </button>
        </div>
      </div>
    </ModalTemplate>
  );
}
