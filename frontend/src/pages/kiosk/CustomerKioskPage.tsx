import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faArrowLeft,
  faArrowRight,
  faCamera,
  faCheck,
  faCheckCircle,
  faChevronLeft,
  faChevronRight,
  faCropSimple,
  faDownload,
  faFileWord,
  faMinus,
  faPlus,
  faPrint,
  faQrcode,
  faRotateRight,
  faSliders,
  faSpinner,
  faTrash,
  faUpload,
  faWandMagicSparkles
} from '@fortawesome/free-solid-svg-icons';
import { ErrorAlertBanner } from '../../components/templates/ErrorAlertBanner';
import { ModalTemplate } from '../../components/templates/ModalTemplate';
import { apiRequest } from '../../lib/apiClient';
import { generateUuid } from '../../lib/crypto';
import { decodeCustomerQrToken } from '../../lib/encryptedRouter';
import {
  applyDynamicShopPwaMetadata,
  consumeSharedFilesFromPwa,
  detectBrowserPlatform,
  getLastShopParams,
  saveLastShopParams
} from '../../lib/pwaShare';
import {
  bakeImageRotation,
  buildCanvasFilterCss,
  compileImagesToPdf,
  cropNormalizedImage,
  detectDocumentCropBox,
  ImageFilterMode,
  NormalizedCropRect,
  renderPdfFileToScannedPages,
  ScannedPageItem
} from '../../lib/pdfProcessor';
import { supabase } from '../../lib/supabase';

interface KioskShopInfo {
  shop_id: string;
  shop_code: string;
  shop_name: string;
  per_page_bw: number;
  per_page_color: number;
  per_page_bw_duplex?: number | null;
  per_page_color_duplex?: number | null;
  duplex_discount_percent: number;
  legal_surcharge_per_page: number;
  photo_paper_per_page: number;
  supported_paper_sizes: string[];
  allow_customer_name_optional: boolean;
  is_service_allowed: boolean;
  unavailable_reason: string | null;
}

interface SubmittedJobReceipt {
  job_id: string;
  token_number: number;
  customer_display_label: string;
  customer_tracking_secret: string;
  gross_amount: number;
  expires_at: string;
}

interface LiveJobStatus {
  job_id: string;
  customer_display_label: string;
  status: string;
  payment_status: string;
  total_pages: number;
  copies: number;
  net_payable: number;
  assigned_printer_name: string | null;
  failure_reason: string | null;
}

type UploadMode = 'NONE' | 'STUDIO_PAGES' | 'DOCX';
type KioskViewStep = 'START' | 'STUDIO' | 'CHECKOUT' | 'RECEIPT';

const FILTER_PRESETS: Array<{ id: ImageFilterMode; label: string }> = [
  { id: 'ORIGINAL', label: 'Original' },
  { id: 'LIGHTEN', label: 'Lighten' },
  { id: 'MAGIC_COLOR', label: 'Magic Color' },
  { id: 'GRAYSCALE', label: 'Grayscale' },
  { id: 'BW_CONTRAST', label: 'B&W' }
];

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function CustomerKioskPage() {
  const params = new URLSearchParams(window.location.search);
  const savedParams = getLastShopParams();
  const encryptedToken = params.get('q') || (params.get('shared') ? savedParams.q ?? null : null);
  const directShopId = params.get('shopId') || (params.get('shared') ? savedParams.shopId ?? null : null);
  const shopIdentifier = decodeCustomerQrToken(encryptedToken) || directShopId;

  const [shop, setShop] = useState<KioskShopInfo | null>(null);
  const [loadingShop, setLoadingShop] = useState(true);
  const [parsingFiles, setParsingFiles] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // PWA Install & Share Target state
  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [installHelpOpen, setInstallHelpOpen] = useState(false);
  const platformType = useMemo(() => detectBrowserPlatform(), []);

  const [viewStep, setViewStep] = useState<KioskViewStep>('START');
  const [uploadMode, setUploadMode] = useState<UploadMode>('NONE');
  const [studioPages, setStudioPages] = useState<ScannedPageItem[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [sourceWasPdf, setSourceWasPdf] = useState(false);

  const [cropActive, setCropActive] = useState(false);
  const [showSliders, setShowSliders] = useState(false);

  const [docFile, setDocFile] = useState<File | null>(null);
  const [docPagesEstimate, setDocPagesEstimate] = useState(1);

  // Print Options (copies stored as string so users can backspace 1 or type 0 / 2 / 10 freely!)
  const [customerName, setCustomerName] = useState('');
  const [isColor, setIsColor] = useState(false);
  const [colorPagesInput, setColorPagesInput] = useState('');
  const isDuplex = false; // Customer-side duplex UI hidden for now; vendor still manages duplex settings
  const [paperSize, setPaperSize] = useState('A4');
  const [orientation, setOrientation] = useState<'AUTO' | 'PORTRAIT' | 'LANDSCAPE'>('AUTO');
  const [copiesInput, setCopiesInput] = useState('1');

  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<SubmittedJobReceipt | null>(null);
  const [liveStatus, setLiveStatus] = useState<LiveJobStatus | null>(null);

  useEffect(() => {
    const standaloneMatch = window.matchMedia?.('(display-mode: standalone)')?.matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsStandalone(Boolean(standaloneMatch));

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall);
  }, []);

  useEffect(() => {
    async function loadShop() {
      if (!shopIdentifier) {
        setLoadingShop(false);
        return;
      }
      setLoadingShop(true);
      setErrorMsg(null);
      try {
        const res = await apiRequest<{ ok: true; shop: KioskShopInfo }>('/api/kiosk/shop-info', {
          method: 'POST',
          body: { shopIdentifier }
        });
        setShop(res.shop);
        saveLastShopParams({ q: encryptedToken, shopId: directShopId || res.shop.shop_code });
        applyDynamicShopPwaMetadata(res.shop.shop_name, encryptedToken, directShopId || res.shop.shop_code);

        if (res.shop.supported_paper_sizes.length > 0) {
          setPaperSize(res.shop.supported_paper_sizes[0]);
        }

        // Consume any files shared directly from OS / WhatsApp Share Sheet into PWA!
        const sharedFiles = await consumeSharedFilesFromPwa();
        if (sharedFiles.length > 0) {
          await processSelectedFiles(sharedFiles);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load print shop details.');
      } finally {
        setLoadingShop(false);
      }
    }
    void loadShop();
  }, [shopIdentifier, encryptedToken, directShopId]);

  useEffect(() => {
    if (!receipt) return;
    let active = true;

    async function refreshStatus() {
      if (!receipt) return;
      try {
        const res = await apiRequest<{ ok: true; job: LiveJobStatus }>('/api/kiosk/job-status', {
          method: 'POST',
          body: { job_id: receipt.job_id, tracking_secret: receipt.customer_tracking_secret }
        });
        if (active) setLiveStatus(res.job);
      } catch (err) {
        if (active) setErrorMsg(err instanceof Error ? err.message : 'Status check failed.');
      }
    }

    void refreshStatus();
    const timer = window.setInterval(() => void refreshStatus(), 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [receipt]);

  const activePage = studioPages[activeIndex] ?? null;
  const parsedCopies = parseInt(copiesInput, 10);
  const copiesValid = Number.isFinite(parsedCopies) && parsedCopies >= 1;

  const effectivePages = useMemo(() => {
    if (uploadMode === 'STUDIO_PAGES') return studioPages.length;
    if (uploadMode === 'DOCX') return Math.max(1, docPagesEstimate);
    return 0;
  }, [uploadMode, studioPages.length, docPagesEstimate]);

  const parsedColorInput = colorPagesInput.trim() === '' ? effectivePages : parseInt(colorPagesInput, 10);
  const colorPagesInvalid =
    isColor &&
    effectivePages > 1 &&
    (!Number.isFinite(parsedColorInput) || parsedColorInput < 0 || parsedColorInput > effectivePages);
  const clampedColorPages = !isColor
    ? 0
    : effectivePages <= 1
    ? effectivePages
    : Math.min(Math.max(Number.isFinite(parsedColorInput) ? parsedColorInput : effectivePages, 0), effectivePages);

  const estimatedPrice = useMemo(() => {
    if (!shop || effectivePages <= 0 || !copiesValid) return 0;
    const effColor = clampedColorPages;
    const bw = Math.max(effectivePages - effColor, 0);
    const hasExplicitBwDuplex = isDuplex && shop.per_page_bw_duplex !== null && shop.per_page_bw_duplex !== undefined;
    const hasExplicitColorDuplex = isDuplex && shop.per_page_color_duplex !== null && shop.per_page_color_duplex !== undefined;
    const bwRate = hasExplicitBwDuplex ? Number(shop.per_page_bw_duplex) : Number(shop.per_page_bw);
    const colorRate = hasExplicitColorDuplex ? Number(shop.per_page_color_duplex) : Number(shop.per_page_color);

    let unitTotal =
      paperSize.toUpperCase() === 'PHOTO'
        ? effectivePages * Number(shop.photo_paper_per_page)
        : bw * bwRate +
          effColor * colorRate +
          (paperSize.toUpperCase() === 'LEGAL' ? effectivePages * Number(shop.legal_surcharge_per_page) : 0);

    if (isDuplex && !hasExplicitBwDuplex && !hasExplicitColorDuplex && Number(shop.duplex_discount_percent) > 0) {
      unitTotal = unitTotal * (1 - Number(shop.duplex_discount_percent) / 100);
    }
    return Number((unitTotal * parsedCopies).toFixed(2));
  }, [shop, effectivePages, isColor, clampedColorPages, paperSize, isDuplex, copiesValid, parsedCopies]);

  async function processSelectedFiles(files: File[]) {
    if (files.length === 0) return;
    setErrorMsg(null);
    setParsingFiles(true);

    try {
      const first = files[0];

      if (first.type === 'application/pdf' || first.name.toLowerCase().endsWith('.pdf')) {
        const renderedPages = await renderPdfFileToScannedPages(first, generateUuid);
        const startAt = studioPages.length;
        setUploadMode('STUDIO_PAGES');
        setSourceWasPdf(true);
        setDocFile(null);
        setStudioPages((prev) => [...prev, ...renderedPages]);
        setActiveIndex(startAt);
        setCropActive(false);
        setViewStep('STUDIO');
      } else if (/\.(docx?|pptx?)$/i.test(first.name)) {
        setUploadMode('DOCX');
        setDocFile(first);
        setDocPagesEstimate(1);
        setStudioPages([]);
        setViewStep('CHECKOUT');
      } else {
        const added: ScannedPageItem[] = [];
        for (const f of files) {
          if (!f.type.startsWith('image/')) {
            throw new Error(`Unsupported file type: ${f.name}`);
          }
          added.push({
            id: generateUuid(),
            name: f.name,
            previewUrl: URL.createObjectURL(f),
            sourceBlob: f,
            rotation: 0,
            filter: 'MAGIC_COLOR',
            brightness: 100,
            contrast: 100
          });
        }
        const startAt = studioPages.length;
        setUploadMode('STUDIO_PAGES');
        setDocFile(null);
        setStudioPages((prev) => [...prev, ...added]);
        setActiveIndex(startAt);
        setCropActive(false);
        setViewStep('STUDIO');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load selected file.');
    } finally {
      setParsingFiles(false);
    }
  }

  async function handleFilesPicked(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    try {
      await processSelectedFiles(Array.from(fileList));
    } finally {
      e.target.value = '';
    }
  }

  async function handleInstallShopIcon() {
    if (deferredInstallPrompt) {
      await deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setDeferredInstallPrompt(null);
      }
      return;
    }
    setInstallHelpOpen(true);
  }

  function updatePage(id: string, patch: Partial<ScannedPageItem>) {
    setStudioPages((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  }

  async function handleRotateActivePage() {
    if (!activePage) return;
    try {
      const baked = await bakeImageRotation(activePage.previewUrl, 90);
      updatePage(activePage.id, {
        previewUrl: baked.url,
        sourceBlob: baked.blob,
        rotation: 0
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to rotate page.');
    }
  }

  function removeActivePage() {
    if (!activePage) return;
    const next = studioPages.filter((p) => p.id !== activePage.id);
    setStudioPages(next);
    if (next.length === 0) {
      setUploadMode('NONE');
      setViewStep('START');
      setActiveIndex(0);
    } else {
      setActiveIndex(Math.min(activeIndex, next.length - 1));
    }
  }

  async function handleSubmitJob(e: React.FormEvent) {
    e.preventDefault();
    if (!shop) return;
    if (!copiesValid) {
      setErrorMsg('Number of copies must be at least 1 before submitting.');
      return;
    }

    setErrorMsg(null);
    setSubmitting(true);

    try {
      let uploadBlob: Blob;
      let originalFilename: string;
      let sourceFormat: 'PDF' | 'DOCX' | 'DOC' | 'PPTX' | 'PPT' | 'IMAGE_JPEG';
      let storedFormat: 'PDF' | 'DOCX' | 'DOC' | 'PPTX' | 'PPT';
      let mimeType: string;
      const totalPagesToSubmit = effectivePages;
      let qualityPreset: 'HIGH_PRINT' | 'GRAYSCALE_ENHANCED' | 'BW_SCAN_CONTRAST' | 'ORIGINAL_MAX' = 'HIGH_PRINT';

      if (uploadMode === 'STUDIO_PAGES') {
        uploadBlob = await compileImagesToPdf(studioPages);
        originalFilename = sourceWasPdf ? `document_${Date.now()}.pdf` : `scan_${Date.now()}.pdf`;
        sourceFormat = sourceWasPdf ? 'PDF' : 'IMAGE_JPEG';
        storedFormat = 'PDF';
        mimeType = 'application/pdf';
        if (studioPages.some((p) => p.filter === 'BW_CONTRAST')) qualityPreset = 'BW_SCAN_CONTRAST';
        else if (studioPages.some((p) => p.filter === 'GRAYSCALE')) qualityPreset = 'GRAYSCALE_ENHANCED';
      } else if (uploadMode === 'DOCX' && docFile) {
        uploadBlob = docFile;
        originalFilename = docFile.name;
        const lower = docFile.name.toLowerCase();
        if (lower.endsWith('.pptx')) {
          sourceFormat = 'PPTX';
          storedFormat = 'PPTX';
          mimeType = docFile.type || 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
        } else if (lower.endsWith('.ppt')) {
          sourceFormat = 'PPT';
          storedFormat = 'PPT';
          mimeType = docFile.type || 'application/vnd.ms-powerpoint';
        } else if (lower.endsWith('.doc')) {
          sourceFormat = 'DOC';
          storedFormat = 'DOC';
          mimeType = docFile.type || 'application/msword';
        } else {
          sourceFormat = 'DOCX';
          storedFormat = 'DOCX';
          mimeType = docFile.type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
        }
      } else {
        throw new Error('Please scan or upload a file first.');
      }

      const ext = storedFormat.toLowerCase();
      const storagePath = `${shop.shop_id}/${generateUuid()}/${Date.now()}.${ext}`;
      const { error: uploadErr } = await supabase.storage
        .from('ephemeral-print-jobs')
        .upload(storagePath, uploadBlob, { contentType: mimeType, upsert: false });

      if (uploadErr) {
        throw new Error(`File upload failed: ${uploadErr.message}`);
      }

      const effColor = clampedColorPages;

      const res = await apiRequest<{ ok: true; job: SubmittedJobReceipt }>('/api/kiosk/jobs', {
        method: 'POST',
        body: {
          shop_id: shop.shop_id,
          customer_name: customerName.trim() || null,
          total_pages: totalPagesToSubmit,
          color_pages: effColor,
          copies: parsedCopies,
          is_color: isColor,
          is_duplex: isDuplex,
          paper_size: paperSize,
          page_orientation: orientation,
          quality_preset: qualityPreset,
          files: [
            {
              original_filename: originalFilename,
              source_format: sourceFormat,
              stored_format: storedFormat,
              mime_type: mimeType,
              file_size_bytes: uploadBlob.size,
              page_count: totalPagesToSubmit,
              dpi_quality: 300,
              layout_spec: { paper_size: paperSize, orientation },
              storage_path: storagePath
            }
          ]
        }
      });

      setReceipt(res.job);
      setViewStep('RECEIPT');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to submit print job.');
    } finally {
      setSubmitting(false);
    }
  }

  if (!shopIdentifier) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-dynamics-canvas p-4">
        <div className="dynamics-card max-w-md w-full p-6 text-center space-y-3">
          <FontAwesomeIcon icon={faQrcode} className="text-3xl text-dynamics-blue" />
          <h1 className="text-base font-semibold">Scan Shop Counter QR Code</h1>
          <p className="text-sm text-dynamics-textMuted">
            Point your smartphone camera at the SoftScani QR poster on the print shop counter to upload and print securely.
          </p>
        </div>
      </div>
    );
  }

  // FULL-SCREEN MOBILE SCANNER & MULTI-PAGE STUDIO (Images + Multi-page PDFs!)
  if (viewStep === 'STUDIO' && uploadMode === 'STUDIO_PAGES' && activePage) {
    return (
      <div className="fixed inset-0 z-40 flex flex-col bg-[#1B1A19] text-white select-none">
        <header className="h-12 px-3 bg-[#11100F] border-b border-white/10 flex items-center justify-between shrink-0">
          <button
            type="button"
            onClick={() => {
              setCropActive(false);
              setViewStep('START');
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-white/90 hover:bg-white/10 rounded-dynamics"
          >
            <FontAwesomeIcon icon={faArrowLeft} />
            <span>Back</span>
          </button>

          <div className="text-xs font-semibold tracking-wide">
            Page {activeIndex + 1} of {studioPages.length}
          </div>

          <div className="flex items-center gap-1.5">
            <label className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white/10 hover:bg-white/20 rounded-dynamics cursor-pointer">
              <FontAwesomeIcon icon={faPlus} />
              <span>Add</span>
              <input type="file" multiple accept="image/*,application/pdf" onChange={handleFilesPicked} className="hidden" />
            </label>
            {!cropActive && (
              <button
                type="button"
                onClick={() => setViewStep('CHECKOUT')}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-dynamics-blue hover:bg-dynamics-blueHover rounded-dynamics"
              >
                <span>Next</span>
                <FontAwesomeIcon icon={faArrowRight} />
              </button>
            )}
          </div>
        </header>

        {errorMsg && (
          <div className="px-3 pt-2 shrink-0">
            <ErrorAlertBanner title="Scanner Error" message={errorMsg} onDismiss={() => setErrorMsg(null)} />
          </div>
        )}

        {cropActive ? (
          <TouchCropStage
            page={activePage}
            onCancel={() => setCropActive(false)}
            onRotate={handleRotateActivePage}
            onError={(msg) => setErrorMsg(msg)}
            onApply={(croppedUrl, croppedBlob) => {
              updatePage(activePage.id, { previewUrl: croppedUrl, sourceBlob: croppedBlob, rotation: 0 });
              setCropActive(false);
            }}
          />
        ) : (
          <>
            <div className="flex-1 min-h-0 relative flex items-center justify-center p-3 overflow-hidden">
              <img
                src={activePage.previewUrl}
                alt={`Page ${activeIndex + 1}`}
                style={{
                  filter: buildCanvasFilterCss(activePage.filter, activePage.brightness, activePage.contrast)
                }}
                className="max-w-full max-h-full object-contain shadow-lg"
              />

              {studioPages.length > 1 && (
                <>
                  <button
                    type="button"
                    disabled={activeIndex === 0}
                    onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                    aria-label="Previous page"
                    className="absolute left-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/65 text-white disabled:opacity-25 flex items-center justify-center"
                  >
                    <FontAwesomeIcon icon={faChevronLeft} />
                  </button>
                  <button
                    type="button"
                    disabled={activeIndex === studioPages.length - 1}
                    onClick={() => setActiveIndex((i) => Math.min(studioPages.length - 1, i + 1))}
                    aria-label="Next page"
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/65 text-white disabled:opacity-25 flex items-center justify-center"
                  >
                    <FontAwesomeIcon icon={faChevronRight} />
                  </button>
                </>
              )}
            </div>

            {showSliders && (
              <div className="px-4 py-2.5 bg-[#252423] border-t border-white/10 space-y-2 text-xs shrink-0">
                <div className="flex items-center gap-3">
                  <span className="w-20 text-white/80">Brightness</span>
                  <input
                    type="range"
                    min={60}
                    max={150}
                    value={activePage.brightness}
                    onChange={(e) => updatePage(activePage.id, { brightness: Number(e.target.value) })}
                    className="flex-1 accent-dynamics-blue"
                  />
                  <span className="w-10 text-right">{activePage.brightness}%</span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="w-20 text-white/80">Contrast</span>
                  <input
                    type="range"
                    min={75}
                    max={220}
                    value={activePage.contrast}
                    onChange={(e) => updatePage(activePage.id, { contrast: Number(e.target.value) })}
                    className="flex-1 accent-dynamics-blue"
                  />
                  <span className="w-10 text-right">{activePage.contrast}%</span>
                </div>
              </div>
            )}

            <footer className="bg-[#11100F] border-t border-white/10 px-3 pt-2.5 pb-3 space-y-2.5 shrink-0">
              <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                {FILTER_PRESETS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => updatePage(activePage.id, { filter: f.id })}
                    className={`px-3 py-1.5 text-xs font-medium rounded-dynamics whitespace-nowrap transition-colors shrink-0 ${
                      activePage.filter === f.id
                        ? 'bg-dynamics-blue text-white font-semibold'
                        : 'bg-white/10 text-white/85 hover:bg-white/20'
                    }`}
                  >
                    <FontAwesomeIcon icon={faWandMagicSparkles} className="mr-1.5" />
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-4 gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setCropActive(true)}
                  className="flex flex-col items-center justify-center gap-1 py-2 bg-white/10 hover:bg-white/20 rounded-dynamics"
                >
                  <FontAwesomeIcon icon={faCropSimple} />
                  <span>Crop</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleRotateActivePage()}
                  className="flex flex-col items-center justify-center gap-1 py-2 bg-white/10 hover:bg-white/20 rounded-dynamics"
                >
                  <FontAwesomeIcon icon={faRotateRight} />
                  <span>Rotate</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowSliders((s) => !s)}
                  className={`flex flex-col items-center justify-center gap-1 py-2 rounded-dynamics ${
                    showSliders ? 'bg-dynamics-blue text-white' : 'bg-white/10 hover:bg-white/20'
                  }`}
                >
                  <FontAwesomeIcon icon={faSliders} />
                  <span>Tune</span>
                </button>
                <button
                  type="button"
                  onClick={removeActivePage}
                  className="flex flex-col items-center justify-center gap-1 py-2 bg-white/10 hover:bg-dynamics-danger/80 text-red-300 rounded-dynamics"
                >
                  <FontAwesomeIcon icon={faTrash} />
                  <span>Delete</span>
                </button>
              </div>
            </footer>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-dynamics-canvas text-dynamics-text">
      <header className="h-12 bg-dynamics-blue text-white px-3 sm:px-4 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <img src="/icon-192.png" alt="SoftScani" className="w-7 h-7 rounded-dynamics object-cover shrink-0 bg-[#0D1117]" />
          <div className="min-w-0 leading-tight">
            <div className="font-semibold text-sm sm:text-base truncate">
              {shop?.shop_name ?? 'SoftScani'}
            </div>
            <div className="text-[10px] text-white/80 truncate">SoftScani</div>
          </div>
        </div>
        <span className="text-[11px] bg-white/15 px-2 py-0.5 rounded-dynamics shrink-0">
          <FontAwesomeIcon icon={faPrint} className="mr-1" /> Zero-Retention
        </span>
      </header>

      <main className="flex-1 w-full max-w-xl mx-auto px-3 py-4 sm:p-5 flex flex-col gap-3.5">
        <ErrorAlertBanner title="Error" message={errorMsg} onDismiss={() => setErrorMsg(null)} />

        {loadingShop ? (
          <div className="dynamics-card p-8 text-center text-sm text-dynamics-textMuted">
            <FontAwesomeIcon icon={faSpinner} spin className="mr-2 text-dynamics-blue" />
            Connecting to print station...
          </div>
        ) : !shop ? null : !shop.is_service_allowed ? (
          <div className="dynamics-card p-6 text-center space-y-2 border-dynamics-warning">
            <h2 className="text-base font-semibold text-dynamics-warning">Service Temporarily Unavailable</h2>
            <p className="text-sm text-dynamics-textMuted">{shop.unavailable_reason}</p>
          </div>
        ) : viewStep === 'RECEIPT' && receipt ? (
          <div className="dynamics-card p-6 text-center space-y-4 my-auto">
            <FontAwesomeIcon icon={faCheckCircle} className="text-4xl text-dynamics-success" />
            <div>
              <div className="text-xs uppercase tracking-wide text-dynamics-textMuted">Your Counter Token</div>
              <div className="text-3xl font-bold text-dynamics-blue mt-1">
                {liveStatus?.customer_display_label ?? receipt.customer_display_label}
              </div>
            </div>
            <div className="p-3.5 bg-dynamics-rail rounded-dynamics text-sm space-y-1">
              <div>
                Status: <strong className="text-dynamics-blueDark">{liveStatus?.status ?? 'PENDING_APPROVAL'}</strong>
              </div>
              <div>
                Payable at Counter:{' '}
                <strong>Rs. {Number(liveStatus?.net_payable ?? receipt.gross_amount).toFixed(2)}</strong>
              </div>
              {liveStatus?.assigned_printer_name && (
                <div className="text-xs text-dynamics-textMuted">Printer: {liveStatus.assigned_printer_name}</div>
              )}
              {liveStatus?.failure_reason && (
                <div className="text-xs text-dynamics-danger">{liveStatus.failure_reason}</div>
              )}
            </div>
            <p className="text-xs text-dynamics-textMuted">
              Pay cash at the counter and mention your Token. Files delete automatically right after printing.
            </p>
            <button
              type="button"
              onClick={() => {
                setReceipt(null);
                setLiveStatus(null);
                setUploadMode('NONE');
                setStudioPages([]);
                setDocFile(null);
                setCopiesInput('1');
                setViewStep('START');
              }}
              className="dynamics-btn-secondary w-full justify-center py-2.5"
            >
              Print Another Document
            </button>

            {!isStandalone && (
              <div className="pt-3 border-t border-dynamics-border flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleInstallShopIcon()}
                  className="dynamics-btn-primary w-full justify-center py-2.5 text-xs"
                >
                  <FontAwesomeIcon icon={faDownload} />
                  <span>Add &ldquo;{shop.shop_name}&rdquo; App Icon (Quick Share)</span>
                </button>
                <span className="text-[11px] text-dynamics-textMuted">
                  Save {shop.shop_name} to your Home Screen to share PDFs &amp; photos directly next time.
                </span>
              </div>
            )}
          </div>
        ) : (
          <div className="flex-1 flex flex-col gap-3.5">
            <div className="dynamics-card px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs bg-dynamics-rail/70">
              <div className="flex items-center gap-3">
                <span><strong>B&amp;W:</strong> Rs.{shop.per_page_bw}</span>
                <span><strong>Color:</strong> Rs.{shop.per_page_color}</span>
                {Number(shop.duplex_discount_percent) > 0 && (
                  <span className="text-dynamics-success font-medium">Duplex -{shop.duplex_discount_percent}%</span>
                )}
              </div>
              <span className="text-dynamics-textMuted">{shop.supported_paper_sizes.join(' · ')}</span>
            </div>

            {viewStep === 'START' && (
              <div className="dynamics-card p-5 flex-1 flex flex-col justify-center gap-4 text-center">
                <div className="space-y-1">
                  <h1 className="text-base font-semibold">Scan or Upload Document</h1>
                  <p className="text-xs text-dynamics-textMuted">
                    Capture photos or upload multi-page PDFs — crop, rotate &amp; apply filters per page.
                  </p>
                </div>

                {parsingFiles ? (
                  <div className="py-8 text-sm text-dynamics-textMuted">
                    <FontAwesomeIcon icon={faSpinner} spin className="mr-2 text-dynamics-blue" />
                    Rendering pages for preview...
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3">
                    <label className="dynamics-btn-primary justify-center cursor-pointer py-3.5 text-sm">
                      <FontAwesomeIcon icon={faCamera} className="text-base" />
                      <span>Scan with Camera</span>
                      <input type="file" accept="image/*" capture="environment" onChange={handleFilesPicked} className="hidden" />
                    </label>
                    <label className="dynamics-btn-secondary justify-center cursor-pointer py-3.5 text-sm">
                      <FontAwesomeIcon icon={faUpload} className="text-base" />
                      <span>Upload Photos / PDF / Docs / Slides</span>
                      <input
                        type="file"
                        multiple
                        accept="image/*,application/pdf,.doc,.docx,.ppt,.pptx"
                        onChange={handleFilesPicked}
                        className="hidden"
                      />
                    </label>
                  </div>
                )}

                {studioPages.length > 0 && !parsingFiles && (
                  <button
                    type="button"
                    onClick={() => setViewStep('STUDIO')}
                    className="dynamics-btn-secondary justify-center py-2.5 text-xs"
                  >
                    Resume Editing {studioPages.length} Page(s) →
                  </button>
                )}
              </div>
            )}

            {viewStep === 'CHECKOUT' && (
              <form onSubmit={handleSubmitJob} className="space-y-3.5">
                {uploadMode === 'STUDIO_PAGES' && (
                  <div className="dynamics-card p-3.5 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <strong>{studioPages.length} Page(s) Ready</strong>
                      <div className="text-dynamics-textMuted">Edited &amp; ready to assemble for printing</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setViewStep('STUDIO')}
                      className="dynamics-btn-secondary py-1.5 px-2.5 text-xs"
                    >
                      <FontAwesomeIcon icon={faArrowLeft} /> Edit Pages
                    </button>
                  </div>
                )}

                {uploadMode === 'DOCX' && docFile && (
                  <div className="dynamics-card p-4 space-y-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-semibold truncate">
                        <FontAwesomeIcon icon={faFileWord} className="text-dynamics-blue" />
                        <span className="truncate">{docFile.name}</span>
                      </div>
                      <button type="button" onClick={() => setViewStep('START')} className="dynamics-btn-secondary py-1 px-2 text-xs shrink-0">
                        Change
                      </button>
                    </div>
                    <div>
                      <label className="text-xs font-semibold">Page Count</label>
                      <input type="number" min={1} max={1000} className="dynamics-input w-40" value={docPagesEstimate} onChange={(e) => setDocPagesEstimate(Number(e.target.value))} />
                    </div>
                  </div>
                )}

                <div className="dynamics-card p-4 space-y-3">
                  <h2 className="text-sm font-semibold">Print Options &amp; Token</h2>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    {shop.allow_customer_name_optional && (
                      <div className="sm:col-span-2">
                        <label className="text-xs font-semibold">Your Name (Optional)</label>
                        <input
                          className="dynamics-input"
                          value={customerName}
                          onChange={(e) => setCustomerName(e.target.value)}
                          placeholder="e.g. Ali (shows as Ali - 001)"
                        />
                      </div>
                    )}
                    <div>
                      <label className="text-xs font-semibold">Color Mode</label>
                      <select
                        className="dynamics-input"
                        value={isColor ? 'COLOR' : 'BW'}
                        onChange={(e) => {
                          setIsColor(e.target.value === 'COLOR');
                          setColorPagesInput('');
                        }}
                      >
                        <option value="BW">Black &amp; White (Rs.{shop.per_page_bw}/p)</option>
                        <option value="COLOR">Color (Rs.{shop.per_page_color}/p)</option>
                      </select>
                    </div>
                    {isColor && effectivePages > 1 && (
                      <div>
                        <label className="text-xs font-semibold">Color Pages (out of {effectivePages})</label>
                        <input
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          className={`dynamics-input ${colorPagesInvalid ? 'border-dynamics-danger' : ''}`}
                          value={colorPagesInput}
                          onChange={(e) => setColorPagesInput(e.target.value.replace(/[^0-9]/g, ''))}
                          placeholder={`All ${effectivePages} pages`}
                        />
                        {colorPagesInvalid ? (
                          <p className="text-[11px] text-dynamics-danger mt-0.5">
                            Your file has {effectivePages} pages. Use &ldquo;Copies&rdquo; below for extra sets.
                          </p>
                        ) : (
                          <p className="text-[11px] text-dynamics-textMuted mt-0.5">
                            {clampedColorPages} Color + {Math.max(effectivePages - clampedColorPages, 0)} B&amp;W per copy
                          </p>
                        )}
                      </div>
                    )}
                    <div>
                      <label className="text-xs font-semibold">Paper Size</label>
                      <select className="dynamics-input" value={paperSize} onChange={(e) => setPaperSize(e.target.value)}>
                        {shop.supported_paper_sizes.map((sz) => <option key={sz} value={sz}>{sz}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="text-xs font-semibold">Orientation</label>
                      <select className="dynamics-input" value={orientation} onChange={(e) => setOrientation(e.target.value as typeof orientation)}>
                        <option value="AUTO">Auto</option>
                        <option value="PORTRAIT">Portrait</option>
                        <option value="LANDSCAPE">Landscape</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-xs font-semibold">Copies</label>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setCopiesInput(String(Math.max(1, (Number.isFinite(parsedCopies) ? parsedCopies : 1) - 1)))}
                          aria-label="Decrease copies"
                          className="dynamics-btn-secondary px-2.5 py-1.5"
                        >
                          <FontAwesomeIcon icon={faMinus} />
                        </button>
                        <input
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          className={`dynamics-input text-center ${!copiesValid ? 'border-dynamics-danger' : ''}`}
                          value={copiesInput}
                          onChange={(e) => setCopiesInput(e.target.value.replace(/[^0-9]/g, ''))}
                          placeholder="1"
                        />
                        <button
                          type="button"
                          onClick={() => setCopiesInput(String(Math.min(500, (Number.isFinite(parsedCopies) ? parsedCopies : 0) + 1)))}
                          aria-label="Increase copies"
                          className="dynamics-btn-secondary px-2.5 py-1.5"
                        >
                          <FontAwesomeIcon icon={faPlus} />
                        </button>
                      </div>
                      {!copiesValid && (
                        <p className="text-[11px] text-dynamics-danger mt-0.5">Enter at least 1 copy to proceed.</p>
                      )}
                    </div>
                  </div>

                  <div className="p-3 bg-dynamics-blueLight/70 border border-dynamics-blue/30 rounded-dynamics flex items-center justify-between">
                    <div className="text-xs">
                      <div>{effectivePages} page(s) × {copiesValid ? parsedCopies : 0} cop{parsedCopies === 1 ? 'y' : 'ies'}</div>
                      <div className="text-dynamics-textMuted">Pay cash at counter</div>
                    </div>
                    <div className="text-lg font-bold text-dynamics-blueDark">Rs. {estimatedPrice.toFixed(2)}</div>
                  </div>

                  <button type="submit" disabled={submitting || !copiesValid || colorPagesInvalid} className="dynamics-btn-primary w-full justify-center py-3 text-sm">
                    <FontAwesomeIcon icon={submitting ? faSpinner : faPrint} spin={submitting} />
                    <span>{submitting ? 'Compiling & Uploading...' : `Submit Print Job (Rs. ${estimatedPrice.toFixed(2)})`}</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </main>

      <footer className="py-2.5 px-4 text-center text-[11px] text-dynamics-textMuted border-t border-dynamics-border bg-dynamics-surface/70 shrink-0">
        SoftScani · Powered by <strong className="font-semibold text-dynamics-text">Unknown Developer (-__-)</strong>
      </footer>

      <ModalTemplate
        open={installHelpOpen}
        title={`Add "${shop?.shop_name ?? 'SoftScani'}" App Icon`}
        onClose={() => setInstallHelpOpen(false)}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-3 text-sm">
          {platformType === 'ios_safari' ? (
            <ol className="list-decimal pl-5 space-y-1.5 text-xs text-dynamics-textMuted">
              <li>Tap the <strong>Share</strong> icon in Safari&apos;s bottom toolbar.</li>
              <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
              <li>Tap <strong>Add</strong> — an icon named <strong>{shop?.shop_name}</strong> will be created.</li>
            </ol>
          ) : platformType === 'android_chromium' ? (
            <ol className="list-decimal pl-5 space-y-1.5 text-xs text-dynamics-textMuted">
              <li>Open your browser menu (<strong>⋮</strong> top-right in Chrome/Edge).</li>
              <li>Tap <strong>Add to Home screen</strong> or <strong>Install app</strong>.</li>
              <li>Once installed, you can share PDFs &amp; photos directly to <strong>{shop?.shop_name}</strong> from WhatsApp or Gallery!</li>
            </ol>
          ) : (
            <p className="text-xs text-dynamics-textMuted">
              Click the <strong>Install App</strong> icon in your browser&apos;s address bar (or Menu → Install / Create Shortcut) to pin <strong>{shop?.shop_name}</strong> directly to your device.
            </p>
          )}
          <div className="flex justify-end pt-2 border-t border-dynamics-border">
            <button type="button" onClick={() => setInstallHelpOpen(false)} className="dynamics-btn-primary text-xs">
              Got It
            </button>
          </div>
        </div>
      </ModalTemplate>
    </div>
  );
}

// ============================================================================
// NATIVE POINTER-EVENTS TOUCH CROP STAGE (Smooth Horizontal + Vertical + Rotate)
// ============================================================================
type DragMode = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e';

function TouchCropStage({
  page,
  onCancel,
  onRotate,
  onError,
  onApply
}: {
  page: ScannedPageItem;
  onCancel: () => void;
  onRotate: () => Promise<void>;
  onError: (msg: string) => void;
  onApply: (croppedUrl: string, croppedBlob: Blob) => void;
}) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [rect, setRect] = useState<NormalizedCropRect>({ x: 0.05, y: 0.05, width: 0.9, height: 0.9 });
  const [autoCropping, setAutoCropping] = useState(false);
  const [applying, setApplying] = useState(false);

  const dragState = useRef<{
    mode: DragMode;
    startClientX: number;
    startClientY: number;
    startRect: NormalizedCropRect;
    boxW: number;
    boxH: number;
  } | null>(null);

  useEffect(() => {
    setRect({ x: 0.05, y: 0.05, width: 0.9, height: 0.9 });
  }, [page.previewUrl]);

  function startDrag(mode: DragMode, e: React.PointerEvent<HTMLElement>) {
    e.preventDefault();
    e.stopPropagation();
    if (!imgRef.current) return;
    const bounds = imgRef.current.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;

    e.currentTarget.setPointerCapture(e.pointerId);
    dragState.current = {
      mode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startRect: { ...rect },
      boxW: bounds.width,
      boxH: bounds.height
    };
  }

  function handlePointerMove(e: React.PointerEvent<HTMLElement>) {
    const ds = dragState.current;
    if (!ds) return;
    const dx = (e.clientX - ds.startClientX) / ds.boxW;
    const dy = (e.clientY - ds.startClientY) / ds.boxH;
    const minSize = 0.08;
    const s = ds.startRect;

    let x = s.x;
    let y = s.y;
    let w = s.width;
    let h = s.height;

    if (ds.mode === 'move') {
      x = Math.max(0, Math.min(1 - w, s.x + dx));
      y = Math.max(0, Math.min(1 - h, s.y + dy));
    } else {
      if (ds.mode.includes('w')) {
        const nextX = Math.max(0, Math.min(s.x + s.width - minSize, s.x + dx));
        w = s.width - (nextX - s.x);
        x = nextX;
      }
      if (ds.mode.includes('e')) {
        w = Math.max(minSize, Math.min(1 - s.x, s.width + dx));
      }
      if (ds.mode.includes('n')) {
        const nextY = Math.max(0, Math.min(s.y + s.height - minSize, s.y + dy));
        h = s.height - (nextY - s.y);
        y = nextY;
      }
      if (ds.mode.includes('s')) {
        h = Math.max(minSize, Math.min(1 - s.y, s.height + dy));
      }
    }

    setRect({ x, y, width: w, height: h });
  }

  function endDrag() {
    dragState.current = null;
  }

  async function handleAutoCrop() {
    setAutoCropping(true);
    try {
      const detected = await detectDocumentCropBox(page.previewUrl);
      setRect(detected);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Auto-crop detection failed.');
    } finally {
      setAutoCropping(false);
    }
  }

  async function handleApply() {
    setApplying(true);
    try {
      const cropped = await cropNormalizedImage(page.previewUrl, rect);
      onApply(cropped.url, cropped.blob);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to apply crop.');
    } finally {
      setApplying(false);
    }
  }

  return (
    <>
      <div className="flex-1 min-h-0 w-full flex items-center justify-center p-4 bg-black overflow-hidden">
        <div className="relative inline-flex items-center justify-center max-w-full max-h-full">
          <img
            ref={imgRef}
            src={page.previewUrl}
            alt="Crop Target"
            draggable={false}
            className="max-w-full max-h-[calc(100vh-140px)] object-contain block pointer-events-none select-none"
          />

          {/* Dimmed overlay + Interactive Touch Crop Frame */}
          <div
            className="absolute inset-0 touch-none"
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <div
              onPointerDown={(e) => startDrag('move', e)}
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.width * 100}%`,
                height: `${rect.height * 100}%`,
                boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.55)'
              }}
              className="absolute border-2 border-dynamics-blue cursor-move touch-none"
            >
              {/* Rule-of-thirds grid lines */}
              <div className="absolute inset-x-0 top-1/3 border-t border-white/25 pointer-events-none" />
              <div className="absolute inset-x-0 top-2/3 border-t border-white/25 pointer-events-none" />
              <div className="absolute inset-y-0 left-1/3 border-l border-white/25 pointer-events-none" />
              <div className="absolute inset-y-0 left-2/3 border-l border-white/25 pointer-events-none" />

              {/* Left & Right wide horizontal touch handles */}
              <div
                onPointerDown={(e) => startDrag('w', e)}
                className="absolute top-1/2 -left-3 -translate-y-1/2 w-6 h-12 flex items-center justify-center cursor-ew-resize touch-none"
              >
                <div className="w-2 h-8 bg-dynamics-blue border border-white rounded-sm" />
              </div>
              <div
                onPointerDown={(e) => startDrag('e', e)}
                className="absolute top-1/2 -right-3 -translate-y-1/2 w-6 h-12 flex items-center justify-center cursor-ew-resize touch-none"
              >
                <div className="w-2 h-8 bg-dynamics-blue border border-white rounded-sm" />
              </div>

              {/* Top & Bottom vertical touch handles */}
              <div
                onPointerDown={(e) => startDrag('n', e)}
                className="absolute left-1/2 -top-3 -translate-x-1/2 h-6 w-12 flex items-center justify-center cursor-ns-resize touch-none"
              >
                <div className="h-2 w-8 bg-dynamics-blue border border-white rounded-sm" />
              </div>
              <div
                onPointerDown={(e) => startDrag('s', e)}
                className="absolute left-1/2 -bottom-3 -translate-x-1/2 h-6 w-12 flex items-center justify-center cursor-ns-resize touch-none"
              >
                <div className="h-2 w-8 bg-dynamics-blue border border-white rounded-sm" />
              </div>

              {/* 4 Corner handles */}
              <div onPointerDown={(e) => startDrag('nw', e)} className="absolute -left-2.5 -top-2.5 w-5 h-5 bg-dynamics-blue border-2 border-white rounded-full cursor-nwse-resize touch-none" />
              <div onPointerDown={(e) => startDrag('ne', e)} className="absolute -right-2.5 -top-2.5 w-5 h-5 bg-dynamics-blue border-2 border-white rounded-full cursor-nesw-resize touch-none" />
              <div onPointerDown={(e) => startDrag('sw', e)} className="absolute -left-2.5 -bottom-2.5 w-5 h-5 bg-dynamics-blue border-2 border-white rounded-full cursor-nesw-resize touch-none" />
              <div onPointerDown={(e) => startDrag('se', e)} className="absolute -right-2.5 -bottom-2.5 w-5 h-5 bg-dynamics-blue border-2 border-white rounded-full cursor-nwse-resize touch-none" />
            </div>
          </div>
        </div>
      </div>

      <footer className="bg-[#11100F] border-t border-white/10 p-3 grid grid-cols-4 gap-2 text-xs shrink-0">
        <button type="button" onClick={onCancel} className="py-2.5 bg-white/10 hover:bg-white/20 rounded-dynamics font-medium">
          Cancel
        </button>
        <button
          type="button"
          disabled={autoCropping}
          onClick={() => void handleAutoCrop()}
          className="py-2.5 bg-white/10 hover:bg-white/20 rounded-dynamics font-medium inline-flex items-center justify-center gap-1"
        >
          <FontAwesomeIcon icon={faWandMagicSparkles} />
          <span>{autoCropping ? '...' : 'Auto Crop'}</span>
        </button>
        <button
          type="button"
          onClick={() => void onRotate()}
          className="py-2.5 bg-white/10 hover:bg-white/20 rounded-dynamics font-medium inline-flex items-center justify-center gap-1"
        >
          <FontAwesomeIcon icon={faRotateRight} />
          <span>Rotate</span>
        </button>
        <button
          type="button"
          disabled={applying}
          onClick={() => void handleApply()}
          className="py-2.5 bg-dynamics-blue hover:bg-dynamics-blueHover rounded-dynamics font-semibold inline-flex items-center justify-center gap-1"
        >
          <FontAwesomeIcon icon={faCheck} />
          <span>{applying ? '...' : 'Apply'}</span>
        </button>
      </footer>
    </>
  );
}
