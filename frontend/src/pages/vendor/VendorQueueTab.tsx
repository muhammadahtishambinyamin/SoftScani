import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faCheck,
  faDownload,
  faEye,
  faIdCard,
  faPenToSquare,
  faRotateLeft,
  faSliders,
  faSpinner,
  faUpload,
  faVolumeHigh,
  faXmark
} from '@fortawesome/free-solid-svg-icons';
import { DataGridColumn, DataGridTemplate } from '../../components/templates/DataGridTemplate';
import { ErrorAlertBanner } from '../../components/templates/ErrorAlertBanner';
import { ModalTemplate } from '../../components/templates/ModalTemplate';
import { apiRequest } from '../../lib/apiClient';
import { generateUuid } from '../../lib/crypto';
import {
  compileImagesToPdf,
  countPdfFilePages,
  extractJobIdFromPdfFile,
  renderPdfFileToScannedPages,
  tagPdfWithJobId
} from '../../lib/pdfProcessor';
import { supabase } from '../../lib/supabase';
import { IdCardStudioModal } from './IdCardStudioModal';
import { AccountMappingSetting, CoaAccount, QueueJobRow, VendorShop, VendorUserProfile } from './types';

function playArrivalChime(): void {
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.16);
  } catch (err) {
    console.error('Audio chime skipped (browser autoplay restriction):', err);
  }
}

interface InlineDraft {
  amountText: string;
  accountId: string;
}

interface SpecsEditDraft {
  is_color: boolean;
  is_duplex: boolean;
  paper_size: string;
  copies: string;
}

interface VendorQueueTabProps {
  token: string;
  shopId: string;
  shop?: VendorShop;
  supportedPaperSizes?: string[];
  user: VendorUserProfile;
  coa: CoaAccount[];
  accountSettings: AccountMappingSetting[];
  refreshTrigger: number;
}

export function VendorQueueTab({
  token,
  shopId,
  shop,
  supportedPaperSizes = ['A4', 'Letter', 'Legal'],
  user,
  coa,
  accountSettings,
  refreshTrigger
}: VendorQueueTabProps) {
  const [activeQueue, setActiveQueue] = useState<QueueJobRow[]>([]);
  const [recentHistory, setRecentHistory] = useState<QueueJobRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [queueStatusFilter, setQueueStatusFilter] = useState<string>('ALL');
  const [completed12hCount, setCompleted12hCount] = useState<number>(0);

  // Inline row states (no popup needed for approval!)
  const [drafts, setDrafts] = useState<Record<string, InlineDraft>>({});
  const [busyJobId, setBusyJobId] = useState<string | null>(null);

  // Inline specs edit per row
  const [editingSpecsJobId, setEditingSpecsJobId] = useState<string | null>(null);
  const [specsDraft, setSpecsDraft] = useState<SpecsEditDraft | null>(null);

  // Over-amount confirmation modal (ONLY opens if entered amount > actual gross_amount)
  const [overAmountConfirm, setOverAmountConfirm] = useState<{
    job: QueueJobRow;
    enteredAmount: number;
    accountId: string;
  } | null>(null);

  const [reversingJob, setReversingJob] = useState<QueueJobRow | null>(null);

  // Configurable Queue Tools (hideable per operator/browser so screen stays uncluttered)
  const [showPreviewBtn, setShowPreviewBtn] = useState(() => localStorage.getItem('ss_q_show_preview') !== 'false');
  const [showIdEditBtn, setShowIdEditBtn] = useState(() => localStorage.getItem('ss_q_show_edit') !== 'false');
  const [showDownloadBtn, setShowDownloadBtn] = useState(() => localStorage.getItem('ss_q_show_download') !== 'false');
  const [showToolConfig, setShowToolConfig] = useState(false);

  const [dragOverZone, setDragOverZone] = useState(false);
  const [reuploading, setReuploading] = useState(false);
  const [pendingManualAssignFile, setPendingManualAssignFile] = useState<File | null>(null);
  const [manualAssignJobId, setManualAssignJobId] = useState('');

  const [previewModal, setPreviewModal] = useState<{ title: string; url: string; format: string; filename: string } | null>(null);
  const [idCardEditTarget, setIdCardEditTarget] = useState<{ job: QueueJobRow; pageUrls: string[] } | null>(null);
  const [transferOverlay, setTransferOverlay] = useState<{ mode: 'DOWNLOADING' | 'UPLOADING'; title: string; detail: string } | null>(null);
  const [transferNotice, setTransferNotice] = useState<string | null>(null);

  const canApprove = user.is_owner || Boolean(user.permissions.JOB_APPROVAL?.can_approve);
  const canReject = user.is_owner || Boolean(user.permissions.JOB_REJECTION_REVERSAL?.can_edit);
  const canReverse = user.is_owner || Boolean(user.permissions.JOB_REJECTION_REVERSAL?.can_reverse);

  function toggleQueueTool(key: 'preview' | 'edit' | 'download') {
    if (key === 'preview') {
      const next = !showPreviewBtn;
      setShowPreviewBtn(next);
      localStorage.setItem('ss_q_show_preview', String(next));
    } else if (key === 'edit') {
      const next = !showIdEditBtn;
      setShowIdEditBtn(next);
      localStorage.setItem('ss_q_show_edit', String(next));
    } else {
      const next = !showDownloadBtn;
      setShowDownloadBtn(next);
      localStorage.setItem('ss_q_show_download', String(next));
    }
  }

  const cashBankAccounts = useMemo(
    () => coa.filter((c) => c.account_category === 'CASH' || c.account_category === 'BANK_WALLET'),
    [coa]
  );

  const activeSettings = useMemo(
    () => accountSettings.find((s) => s.shop_id === shopId) || accountSettings.find((s) => s.shop_id === null),
    [accountSettings, shopId]
  );

  const defaultCashId =
    user.default_cash_account_id ??
    activeSettings?.default_cash_account_id ??
    cashBankAccounts[0]?.id ??
    '';

  const fetchJobs = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{
        ok: true;
        completed12hCount?: number;
        activeQueue: QueueJobRow[];
        recentHistory: QueueJobRow[];
      }>(
        `/api/vendor/jobs?shopId=${encodeURIComponent(shopId)}`,
        { token }
      );
      setActiveQueue(res.activeQueue);
      setRecentHistory(res.recentHistory);
      if (typeof res.completed12hCount === 'number') {
        setCompleted12hCount(res.completed12hCount);
      }

      // Initialize drafts for newly arrived jobs without overwriting user's active edits
      setDrafts((prev) => {
        const next = { ...prev };
        for (const job of res.activeQueue) {
          if (!next[job.job_id]) {
            next[job.job_id] = {
              amountText: String(Number(job.gross_amount)),
              accountId: defaultCashId
            };
          }
        }
        return next;
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load print queue.');
    } finally {
      setLoading(false);
    }
  }, [shopId, token, defaultCashId]);

  const ACTIVE_STATUSES = useMemo(
    () => new Set(['PENDING_APPROVAL', 'HOLD_FOR_EDIT', 'APPROVED', 'PRINTING', 'FAILED']),
    []
  );

  function mapRecordToQueueRow(rec: Record<string, unknown>): QueueJobRow {
    const id = String(rec.id ?? rec.job_id ?? '');
    return {
      job_id: id,
      id,
      shop_id: String(rec.shop_id ?? shopId),
      customer_display_label: String(rec.customer_display_label ?? `Guest - ${rec.token_number ?? ''}`),
      token_number: Number(rec.token_number ?? 0),
      status: String(rec.status ?? 'PENDING_APPROVAL'),
      payment_mode: String(rec.payment_mode ?? 'CASH'),
      payment_status: String(rec.payment_status ?? 'UNPAID'),
      total_pages: Number(rec.total_pages ?? 1),
      color_pages: Number(rec.color_pages ?? 0),
      bw_pages: Number(rec.bw_pages ?? Math.max(Number(rec.total_pages ?? 1) - Number(rec.color_pages ?? 0), 0)),
      copies: Number(rec.copies ?? 1),
      is_color: Boolean(rec.is_color),
      is_duplex: Boolean(rec.is_duplex),
      paper_size: String(rec.paper_size ?? 'A4'),
      gross_amount: Number(rec.gross_amount ?? 0),
      discount_amount: Number(rec.discount_amount ?? 0),
      net_payable: Number(rec.net_payable ?? Math.max(Number(rec.gross_amount ?? 0) - Number(rec.discount_amount ?? 0), 0)),
      assigned_printer_name: (rec.assigned_printer_name as string | null) ?? null,
      voucher_id: (rec.voucher_id as string | null) ?? null
    };
  }

  const applyJobStatePatch = useCallback(
    (rawRecord: Record<string, unknown>, isInsert = false) => {
      // Ignore realtime patches for jobs older than the 12-hour live queue window
      const tsRaw = rawRecord.created_at ?? rawRecord.queue_position_ts;
      if (tsRaw) {
        const tsMs = new Date(String(tsRaw)).getTime();
        if (Number.isFinite(tsMs) && Date.now() - tsMs > 12 * 60 * 60 * 1000) {
          return;
        }
      }

      const mapped = mapRecordToQueueRow(rawRecord);
      const isActive = ACTIVE_STATUSES.has(mapped.status);

      if (isActive) {
        setActiveQueue((prev) => {
          const exists = prev.some((j) => j.job_id === mapped.job_id);
          if (exists) {
            return prev.map((j) => (j.job_id === mapped.job_id ? { ...j, ...mapped } : j));
          }
          return [...prev, mapped];
        });
        setRecentHistory((prev) => prev.filter((j) => (j.id ?? j.job_id) !== mapped.job_id));

        if (isInsert || mapped.status === 'PENDING_APPROVAL') {
          setDrafts((prev) => {
            if (prev[mapped.job_id] && !isInsert) return prev;
            return {
              ...prev,
              [mapped.job_id]: prev[mapped.job_id] ?? {
                amountText: String(mapped.gross_amount),
                accountId: defaultCashId
              }
            };
          });
        }
      } else {
        setActiveQueue((prev) => {
          const wasActive = prev.some((j) => j.job_id === mapped.job_id);
          if (wasActive && mapped.status === 'COMPLETED') {
            setCompleted12hCount((c) => c + 1);
          }
          return prev.filter((j) => j.job_id !== mapped.job_id);
        });
        setRecentHistory((prev) => {
          const without = prev.filter((j) => (j.id ?? j.job_id) !== mapped.job_id);
          return [mapped, ...without].slice(0, 50);
        });
      }
    },
    [ACTIVE_STATUSES, defaultCashId, shopId]
  );

  useEffect(() => {
    void fetchJobs();
  }, [fetchJobs, refreshTrigger]);

  useEffect(() => {
    const channel = supabase
      .channel(`vendor-jobs-${shopId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tb_print_jobs', filter: `shop_id=eq.${shopId}` },
        (payload) => {
          if (payload.eventType === 'INSERT' && payload.new) {
            if (soundEnabled) playArrivalChime();
            applyJobStatePatch(payload.new as Record<string, unknown>, true);
          } else if (payload.eventType === 'UPDATE' && payload.new) {
            applyJobStatePatch(payload.new as Record<string, unknown>, false);
          } else if (payload.eventType === 'DELETE' && payload.old) {
            const oldId = String((payload.old as Record<string, unknown>).id ?? '');
            if (oldId) {
              setActiveQueue((prev) => prev.filter((j) => j.job_id !== oldId));
              setRecentHistory((prev) => prev.filter((j) => (j.id ?? j.job_id) !== oldId));
            }
          }
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [shopId, soundEnabled, applyJobStatePatch]);

  function getRowDraft(job: QueueJobRow): InlineDraft {
    return (
      drafts[job.job_id] ?? {
        amountText: String(Number(job.gross_amount)),
        accountId: defaultCashId
      }
    );
  }

  function updateRowDraft(job: QueueJobRow, patch: Partial<InlineDraft>) {
    setDrafts((prev) => {
      const curr = prev[job.job_id] ?? {
        amountText: String(Number(job.gross_amount)),
        accountId: defaultCashId
      };
      return { ...prev, [job.job_id]: { ...curr, ...patch } };
    });
  }

  async function executeApproval(job: QueueJobRow, payableAmount: number, accountId: string, confirmOver: boolean) {
    setErrorMsg(null);
    setBusyJobId(job.job_id);
    try {
      const chosenAcc = cashBankAccounts.find((a) => a.id === accountId);
      const channel = chosenAcc?.account_category === 'BANK_WALLET' ? 'BANK_TRANSFER' : 'CASH';

      const res = await apiRequest<{ ok: true; job: Record<string, unknown> }>(
        `/api/vendor/jobs/${job.job_id}/approve`,
        {
          method: 'POST',
          token,
          body: {
            cash_bank_account_id: accountId,
            payable_amount: payableAmount,
            confirm_over_amount: confirmOver,
            payment_channel: channel
          }
        }
      );

      setOverAmountConfirm(null);
      if (res.job) applyJobStatePatch(res.job, false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Approval failed.');
    } finally {
      setBusyJobId(null);
    }
  }

  function handleInlineApproveClick(job: QueueJobRow) {
    const draft = getRowDraft(job);
    const parsedAmount = draft.amountText.trim() === '' ? 0 : Number(draft.amountText);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      setErrorMsg(`Invalid amount entered for ${job.customer_display_label}. Enter 0 or higher.`);
      return;
    }
    if (!draft.accountId) {
      setErrorMsg('Please select a Cash or Bank deposit account.');
      return;
    }

    const actualGross = Number(job.gross_amount);
    if (parsedAmount > actualGross) {
      // ONLY open confirmation popup when entered amount is greater than actual amount!
      setOverAmountConfirm({
        job,
        enteredAmount: parsedAmount,
        accountId: draft.accountId
      });
      return;
    }

    // Immediate approval with ZERO popup (works for exact amount, discounted amount, and 0)
    void executeApproval(job, parsedAmount, draft.accountId, false);
  }

  async function handleSaveInlineSpecs(job: QueueJobRow) {
    if (!specsDraft) return;
    const parsedCopies = parseInt(specsDraft.copies, 10);
    if (!Number.isFinite(parsedCopies) || parsedCopies < 1) {
      setErrorMsg('Copies must be at least 1.');
      return;
    }

    setErrorMsg(null);
    setBusyJobId(job.job_id);
    try {
      const res = await apiRequest<{ ok: true; job: Record<string, unknown> & { gross_amount: number } }>(
        `/api/vendor/jobs/${job.job_id}/specs`,
        {
          method: 'PATCH',
          token,
          body: {
            is_color: specsDraft.is_color,
            color_pages: specsDraft.is_color ? job.total_pages : 0,
            is_duplex: specsDraft.is_duplex,
            paper_size: specsDraft.paper_size,
            copies: parsedCopies
          }
        }
      );

      // Sync inline editable amount to newly recalculated gross_amount and update row in place
      updateRowDraft(job, { amountText: String(Number(res.job.gross_amount)) });
      applyJobStatePatch(res.job, false);
      setEditingSpecsJobId(null);
      setSpecsDraft(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update print settings.');
    } finally {
      setBusyJobId(null);
    }
  }

  async function handleReject(job: QueueJobRow) {
    setErrorMsg(null);
    setBusyJobId(job.job_id);
    try {
      const res = await apiRequest<{ ok: true; job?: Record<string, unknown> }>(
        `/api/vendor/jobs/${job.job_id}/reject`,
        {
          method: 'POST',
          token,
          body: { reason: 'Cancelled by vendor at counter' }
        }
      );
      if (res.job) applyJobStatePatch(res.job, false);
      else applyJobStatePatch({ ...job, id: job.job_id, status: 'CANCELLED' }, false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reject job.');
    } finally {
      setBusyJobId(null);
    }
  }

  async function computeShortJobTag(jobId: string): Promise<string> {
    const data = new TextEncoder().encode(jobId);
    const hashBuf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuf))
      .slice(0, 4)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  async function handleHoldAndDownload(job: QueueJobRow) {
    setErrorMsg(null);
    setTransferNotice(null);
    setBusyJobId(job.job_id);
    setTransferOverlay({
      mode: 'DOWNLOADING',
      title: `Downloading ${job.customer_display_label}...`,
      detail: 'Putting only this task on HOLD_FOR_EDIT and preparing file from secure storage...'
    });
    try {
      const res = await apiRequest<{
        ok: true;
        job: Record<string, unknown>;
        file: {
          signed_url: string;
          download_filename: string;
          stored_format: string;
          mime_type: string;
        };
      }>(`/api/vendor/jobs/${job.job_id}/hold-download`, {
        method: 'POST',
        token,
        body: {}
      });

      if (res.job) applyJobStatePatch(res.job, false);

      setTransferOverlay({
        mode: 'DOWNLOADING',
        title: `Downloading ${res.file.download_filename}...`,
        detail: 'Fetching file bytes & embedding identification tag...'
      });

      const fileResp = await fetch(res.file.signed_url);
      if (!fileResp.ok) throw new Error('Unable to download file from storage.');
      let blob = await fileResp.blob();

      if (
        res.file.stored_format === 'PDF' ||
        res.file.download_filename.toLowerCase().endsWith('.pdf')
      ) {
        blob = await tagPdfWithJobId(blob, job.job_id);
      }

      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = res.file.download_filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
      setTransferNotice(`Downloaded "${res.file.download_filename}" — row placed on HOLD while other tasks continue printing.`);
      window.setTimeout(() => setTransferNotice(null), 6000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Download & hold failed.');
    } finally {
      setTransferOverlay(null);
      setBusyJobId(null);
    }
  }

  async function handleOpenPreview(job: QueueJobRow) {
    setErrorMsg(null);
    setBusyJobId(job.job_id);
    try {
      const res = await apiRequest<{
        ok: true;
        file: { signed_url: string; stored_format: string; original_filename: string };
      }>(`/api/vendor/jobs/${job.job_id}/file-url`, { token });
      setPreviewModal({
        title: `${job.customer_display_label} — ${res.file.original_filename}`,
        url: res.file.signed_url,
        format: res.file.stored_format,
        filename: res.file.original_filename
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Preview unavailable.');
    } finally {
      setBusyJobId(null);
    }
  }

  async function handleOpenIdCardStudio(job: QueueJobRow) {
    setErrorMsg(null);
    setBusyJobId(job.job_id);
    try {
      const res = await apiRequest<{
        ok: true;
        file: { signed_url: string; stored_format: string; original_filename: string };
      }>(`/api/vendor/jobs/${job.job_id}/file-url`, { token });

      let pageUrls: string[] = [];
      if (res.file.stored_format === 'PDF' || res.file.original_filename.toLowerCase().endsWith('.pdf')) {
        const resp = await fetch(res.file.signed_url);
        const blob = await resp.blob();
        const fileObj = new File([blob], res.file.original_filename, { type: 'application/pdf' });
        const pages = await renderPdfFileToScannedPages(fileObj, generateUuid);
        pageUrls = pages.map((p) => p.previewUrl);
      } else if (res.file.stored_format === 'IMAGE_JPEG' || res.file.stored_format === 'IMAGE_PNG') {
        pageUrls = [res.file.signed_url];
      }
      setIdCardEditTarget({ job, pageUrls });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load document for ID Card Studio.');
    } finally {
      setBusyJobId(null);
    }
  }

  async function uploadAndReplaceJobFile(
    targetJob: QueueJobRow,
    editedFileOrBlob: File | Blob,
    filename: string,
    pageCountOverride?: number,
    duplexOverride?: boolean,
    colorOverride?: boolean
  ) {
    setReuploading(true);
    setErrorMsg(null);
    setTransferNotice(null);
    setTransferOverlay({
      mode: 'UPLOADING',
      title: `Uploading edited file for ${targetJob.customer_display_label}...`,
      detail: `Processing "${filename}" and uploading to secure cloud storage...`
    });
    try {
      let uploadBlob: Blob = editedFileOrBlob;
      let finalName = filename;
      let pageCount = pageCountOverride ?? 1;
      let storedFormat: 'PDF' | 'DOCX' | 'DOC' | 'PPTX' | 'PPT' = 'PDF';
      let mimeType = 'application/pdf';

      const lower = filename.toLowerCase();
      if (editedFileOrBlob instanceof File && editedFileOrBlob.type.startsWith('image/')) {
        const imgUrl = URL.createObjectURL(editedFileOrBlob);
        uploadBlob = await compileImagesToPdf([
          {
            id: generateUuid(),
            name: filename,
            previewUrl: imgUrl,
            sourceBlob: editedFileOrBlob,
            rotation: 0,
            filter: 'ORIGINAL',
            brightness: 100,
            contrast: 100
          }
        ]);
        finalName = `${filename.replace(/\.[^.]+$/, '')}.pdf`;
        pageCount = 1;
      } else if (lower.endsWith('.pdf') || editedFileOrBlob.type === 'application/pdf') {
        if (!pageCountOverride && editedFileOrBlob instanceof File) {
          pageCount = await countPdfFilePages(editedFileOrBlob);
        }
        storedFormat = 'PDF';
        mimeType = 'application/pdf';
      } else if (lower.endsWith('.docx')) {
        storedFormat = 'DOCX';
        mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      } else if (lower.endsWith('.doc')) {
        storedFormat = 'DOC';
        mimeType = 'application/msword';
      } else if (lower.endsWith('.pptx')) {
        storedFormat = 'PPTX';
        mimeType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
      } else if (lower.endsWith('.ppt')) {
        storedFormat = 'PPT';
        mimeType = 'application/vnd.ms-powerpoint';
      }

      const ext = storedFormat.toLowerCase();
      const storagePath = `${shopId}/${generateUuid()}/${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from('ephemeral-print-jobs')
        .upload(storagePath, uploadBlob, { contentType: mimeType, upsert: false });
      if (upErr) throw new Error(`Upload failed: ${upErr.message}`);

      setTransferOverlay({
        mode: 'UPLOADING',
        title: `Finalizing ${targetJob.customer_display_label}...`,
        detail: 'Updating job pages, recalculating payable amount, and resuming approval state...'
      });

      const res = await apiRequest<{ ok: true; job: Record<string, unknown> & { gross_amount: number } }>(
        `/api/vendor/jobs/${targetJob.job_id}/replace-file`,
        {
          method: 'POST',
          token,
          body: {
            storage_path: storagePath,
            original_filename: finalName,
            mime_type: mimeType,
            stored_format: storedFormat,
            file_size_bytes: uploadBlob.size,
            page_count: pageCount,
            ...(duplexOverride !== undefined ? { is_duplex: duplexOverride } : {}),
            ...(colorOverride !== undefined ? { is_color: colorOverride } : {})
          }
        }
      );

      updateRowDraft(targetJob, { amountText: String(Number(res.job.gross_amount)) });
      applyJobStatePatch(res.job, false);
      setTransferNotice(`Uploaded "${finalName}" (${pageCount}p) for ${targetJob.customer_display_label}. Collect cash & click Approve & Print.`);
      window.setTimeout(() => setTransferNotice(null), 7000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to replace edited document.');
    } finally {
      setTransferOverlay(null);
      setReuploading(false);
    }
  }

  async function handleDroppedReupload(file: File) {
    setErrorMsg(null);
    const tagMatch = /__ssj_([0-9a-f]{8})/i.exec(file.name);
    if (tagMatch) {
      const targetTag = tagMatch[1].toLowerCase();
      for (const j of activeQueue) {
        const tag = await computeShortJobTag(j.job_id);
        if (tag === targetTag) {
          await uploadAndReplaceJobFile(j, file, file.name);
          return;
        }
      }
    }

    if (file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf') {
      const embeddedJobId = await extractJobIdFromPdfFile(file);
      if (embeddedJobId) {
        const found = activeQueue.find((j) => j.job_id === embeddedJobId);
        if (found) {
          await uploadAndReplaceJobFile(found, file, file.name);
          return;
        }
      }
    }

    const candidates = activeQueue.filter((j) => j.status === 'HOLD_FOR_EDIT' || j.status === 'PENDING_APPROVAL');
    if (candidates.length === 0) {
      setErrorMsg('No active HOLD_FOR_EDIT or PENDING_APPROVAL job found to match this file.');
      return;
    }
    const heldFirst = candidates.find((j) => j.status === 'HOLD_FOR_EDIT') ?? candidates[0];
    setManualAssignJobId(heldFirst.job_id);
    setPendingManualAssignFile(file);
  }

  const pendingCount = activeQueue.filter((j) => j.status === 'PENDING_APPROVAL').length;
  const heldCount = activeQueue.filter((j) => j.status === 'HOLD_FOR_EDIT').length;
  const printingCount = activeQueue.filter((j) => j.status === 'APPROVED' || j.status === 'PRINTING').length;
  const failedCount = activeQueue.filter((j) => j.status === 'FAILED').length;
  const pendingValue = activeQueue
    .filter((j) => j.status === 'PENDING_APPROVAL')
    .reduce((sum, j) => sum + Number(j.gross_amount), 0);

  // Priority Sorting: PENDING_APPROVAL always on top (FIFO), followed by HOLD_FOR_EDIT, FAILED, APPROVED, PRINTING
  const sortedActiveQueue = useMemo(() => {
    const rank = (status: string): number => {
      if (status === 'PENDING_APPROVAL') return 0;
      if (status === 'HOLD_FOR_EDIT') return 1;
      if (status === 'FAILED') return 2;
      if (status === 'APPROVED') return 3;
      if (status === 'PRINTING') return 4;
      return 5;
    };
    return [...activeQueue].sort((a, b) => {
      const ra = rank(a.status);
      const rb = rank(b.status);
      if (ra !== rb) return ra - rb;
      return a.token_number - b.token_number;
    });
  }, [activeQueue]);

  const queueColumns: DataGridColumn<QueueJobRow>[] = [
    {
      key: 'label',
      header: 'Customer - Code',
      render: (r) => (
        <div className="space-y-1">
          <div className="font-semibold text-dynamics-text">{r.customer_display_label}</div>
          <span
            className={`inline-block px-2 py-0.5 text-[10px] font-bold tracking-wide rounded-dynamics ${
              r.status === 'PENDING_APPROVAL'
                ? 'bg-dynamics-warning text-white shadow-sm'
                : r.status === 'HOLD_FOR_EDIT'
                ? 'bg-[#8764B8] text-white shadow-sm'
                : r.status === 'APPROVED' || r.status === 'PRINTING'
                ? 'bg-dynamics-blueLight text-dynamics-blueDark'
                : 'bg-dynamics-danger text-white'
            }`}
          >
            {r.status === 'PENDING_APPROVAL'
              ? 'PENDING APPROVAL'
              : r.status === 'HOLD_FOR_EDIT'
              ? 'HOLD · EDITING'
              : r.status}
          </span>
        </div>
      )
    },
    {
      key: 'specs',
      header: 'Print Specs',
      render: (r) => {
        const isEditing = editingSpecsJobId === r.job_id && specsDraft;
        if (isEditing) {
          return (
            <div className="flex flex-wrap items-center gap-1.5 min-w-[260px]">
              <select
                className="dynamics-input w-auto py-1 px-1.5 text-xs"
                value={specsDraft.is_color ? 'COLOR' : 'BW'}
                onChange={(e) => setSpecsDraft({ ...specsDraft, is_color: e.target.value === 'COLOR' })}
              >
                <option value="BW">B&amp;W</option>
                <option value="COLOR">Color</option>
              </select>
              <select
                className="dynamics-input w-auto py-1 px-1.5 text-xs"
                value={specsDraft.is_duplex ? 'DUPLEX' : 'SIMPLEX'}
                onChange={(e) => setSpecsDraft({ ...specsDraft, is_duplex: e.target.value === 'DUPLEX' })}
              >
                <option value="SIMPLEX">1-Side</option>
                <option value="DUPLEX">Duplex</option>
              </select>
              <select
                className="dynamics-input w-auto py-1 px-1.5 text-xs"
                value={specsDraft.paper_size}
                onChange={(e) => setSpecsDraft({ ...specsDraft, paper_size: e.target.value })}
              >
                {supportedPaperSizes.map((sz) => (
                  <option key={sz} value={sz}>{sz}</option>
                ))}
              </select>
              <input
                type="number"
                min={1}
                className="dynamics-input w-14 py-1 px-1.5 text-xs text-center"
                value={specsDraft.copies}
                onChange={(e) => setSpecsDraft({ ...specsDraft, copies: e.target.value })}
                title="Copies"
              />
              <button
                type="button"
                disabled={busyJobId === r.job_id}
                onClick={() => void handleSaveInlineSpecs(r)}
                className="dynamics-btn-primary py-1 px-2 text-xs"
              >
                <FontAwesomeIcon icon={faCheck} />
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingSpecsJobId(null);
                  setSpecsDraft(null);
                }}
                className="dynamics-btn-secondary py-1 px-2 text-xs"
              >
                <FontAwesomeIcon icon={faXmark} />
              </button>
            </div>
          );
        }

        return (
          <div className="flex items-center gap-2">
            <div className="text-xs leading-snug">
              <div className="font-medium text-dynamics-text">
                {r.total_pages}p × {r.copies} · {r.is_color ? 'Color' : 'B&W'}
              </div>
              <div className="text-dynamics-textMuted">
                {r.paper_size} · {r.is_duplex ? 'Duplex' : 'Single-Sided'}
              </div>
            </div>
            {r.status === 'PENDING_APPROVAL' && canApprove && (
              <button
                type="button"
                title="Edit Print Settings"
                onClick={() => {
                  setEditingSpecsJobId(r.job_id);
                  setSpecsDraft({
                    is_color: r.is_color,
                    is_duplex: r.is_duplex,
                    paper_size: r.paper_size,
                    copies: String(r.copies)
                  });
                }}
                className="dynamics-btn-secondary py-1 px-1.5 text-xs"
              >
                <FontAwesomeIcon icon={faPenToSquare} />
              </button>
            )}
          </div>
        );
      }
    },
    {
      key: 'amount',
      header: 'Payable Amount (Rs.)',
      render: (r) => {
        const actualGross = Number(r.gross_amount);
        if (r.status !== 'PENDING_APPROVAL') {
          return (
            <div className="text-xs">
              <div className="font-semibold">Rs. {Number(r.net_payable).toFixed(2)}</div>
              {Number(r.discount_amount) > 0 && (
                <div className="text-dynamics-success">Disc: Rs. {Number(r.discount_amount).toFixed(2)}</div>
              )}
            </div>
          );
        }

        const draft = getRowDraft(r);
        const entered = draft.amountText.trim() === '' ? 0 : Number(draft.amountText);
        const diff = Number.isFinite(entered) ? actualGross - entered : 0;

        return (
          <div className="w-36 space-y-0.5">
            <div className="flex items-center gap-1">
              <input
                type="number"
                step="0.01"
                min="0"
                value={draft.amountText}
                onChange={(e) => updateRowDraft(r, { amountText: e.target.value })}
                className="dynamics-input py-1 px-2 text-xs font-semibold text-right"
              />
            </div>
            <div className="text-[11px] flex justify-between">
              <span className="text-dynamics-textMuted">Actual: {actualGross.toFixed(0)}</span>
              {diff > 0.001 && (
                <span className="text-dynamics-success font-semibold">Disc: {diff.toFixed(2)}</span>
              )}
              {diff < -0.001 && (
                <span className="text-dynamics-warning font-semibold">+{Math.abs(diff).toFixed(2)}</span>
              )}
            </div>
          </div>
        );
      }
    },
    {
      key: 'account',
      header: 'Deposit Into Cash / Bank Account',
      render: (r) => {
        if (r.status !== 'PENDING_APPROVAL') {
          return <span className="text-xs text-dynamics-textMuted">{r.assigned_printer_name ?? 'Queued'}</span>;
        }
        const draft = getRowDraft(r);
        return (
          <select
            className="dynamics-input py-1 px-2 text-xs min-w-[180px]"
            value={draft.accountId}
            onChange={(e) => updateRowDraft(r, { accountId: e.target.value })}
          >
            {cashBankAccounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.account_code} — {acc.account_name}
              </option>
            ))}
          </select>
        );
      }
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (r) => {
        const isBusy = busyJobId === r.job_id;
        const canModifyFile = r.status === 'PENDING_APPROVAL' || r.status === 'HOLD_FOR_EDIT';
        return (
          <div className="inline-flex flex-wrap justify-end gap-1">
            {canModifyFile && showPreviewBtn && (
              <button
                type="button"
                disabled={isBusy}
                title="Preview Uploaded File"
                onClick={() => void handleOpenPreview(r)}
                className="dynamics-btn-secondary py-1.5 px-2 text-xs"
              >
                <FontAwesomeIcon icon={faEye} />
              </button>
            )}
            {canModifyFile && showIdEditBtn && (
              <button
                type="button"
                disabled={isBusy}
                title="ID Card 2x4 Duplex Studio"
                onClick={() => void handleOpenIdCardStudio(r)}
                className="dynamics-btn-secondary py-1.5 px-2 text-xs"
              >
                <FontAwesomeIcon icon={faIdCard} /> ID Card
              </button>
            )}
            {canModifyFile && showDownloadBtn && (
              <button
                type="button"
                disabled={isBusy}
                title="Download & Hold This Job for External Edit"
                onClick={() => void handleHoldAndDownload(r)}
                className="dynamics-btn-secondary py-1.5 px-2 text-xs"
              >
                <FontAwesomeIcon icon={faDownload} /> {r.status === 'HOLD_FOR_EDIT' ? 'Re-Download' : 'Download'}
              </button>
            )}
            {r.status === 'HOLD_FOR_EDIT' && (
              <label className="dynamics-btn-primary py-1.5 px-2.5 text-xs cursor-pointer">
                <FontAwesomeIcon icon={faUpload} /> Re-Upload
                <input
                  type="file"
                  accept="application/pdf,.pdf,image/*,.doc,.docx,.ppt,.pptx"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void uploadAndReplaceJobFile(r, f, f.name);
                    e.target.value = '';
                  }}
                />
              </label>
            )}
            {r.status === 'PENDING_APPROVAL' && canApprove && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleInlineApproveClick(r)}
                className="dynamics-btn-primary py-1.5 px-2.5 text-xs"
              >
                <FontAwesomeIcon icon={isBusy ? faSpinner : faCheck} spin={isBusy} />
                <span>{isBusy ? 'Approving...' : 'Approve & Print'}</span>
              </button>
            )}
            {(r.status === 'PENDING_APPROVAL' || r.status === 'HOLD_FOR_EDIT') && canReject && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleReject(r)}
                className="dynamics-btn-secondary py-1.5 px-2 text-xs"
              >
                <FontAwesomeIcon icon={faXmark} /> Reject
              </button>
            )}
            {(r.status === 'APPROVED' || r.status === 'FAILED') && r.voucher_id && canReverse && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => setReversingJob(r)}
                className="dynamics-btn-secondary py-1.5 px-2 text-xs"
              >
                <FontAwesomeIcon icon={faRotateLeft} /> Revert
              </button>
            )}
          </div>
        );
      }
    }
  ];

  const historyColumns: DataGridColumn<QueueJobRow>[] = [
    { key: 'label', header: 'Customer - Code', render: (r) => <span className="font-medium">{r.customer_display_label}</span> },
    { key: 'pages', header: 'Pages × Copies', render: (r) => `${r.total_pages}p × ${r.copies} (${r.paper_size})` },
    { key: 'disc', header: 'Discount', align: 'right', render: (r) => `Rs. ${Number(r.discount_amount).toFixed(2)}` },
    { key: 'net', header: 'Net Paid', align: 'right', render: (r) => <span className="font-semibold">Rs. {Number(r.net_payable).toFixed(2)}</span> },
    { key: 'status', header: 'Status', render: (r) => r.status },
    { key: 'printer', header: 'Printer', render: (r) => r.assigned_printer_name ?? '—' },
    {
      key: 'rev',
      header: 'Revert',
      align: 'right',
      render: (r) =>
        r.status === 'COMPLETED' && r.voucher_id && canReverse ? (
          <button
            type="button"
            onClick={() => setReversingJob({ ...r, job_id: r.id ?? r.job_id })}
            className="dynamics-btn-secondary py-1 px-2 text-xs"
          >
            <FontAwesomeIcon icon={faRotateLeft} /> Revert Mistake
          </button>
        ) : (
          <span className="text-xs text-dynamics-textMuted">—</span>
        )
    }
  ];

  return (
    <div className="space-y-4">
      <ErrorAlertBanner title="Queue Error" message={errorMsg} onDismiss={() => setErrorMsg(null)} />
      {transferNotice && (
        <div className="p-2.5 bg-dynamics-successBg border border-dynamics-success/30 text-dynamics-success text-xs rounded-dynamics flex items-center justify-between gap-2 font-medium">
          <span>{transferNotice}</span>
          <button type="button" onClick={() => setTransferNotice(null)} className="text-xs font-bold px-1.5">✕</button>
        </div>
      )}

      {/* Last 12 Hours Live Working Shift KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="dynamics-card p-3 border-l-4 border-l-dynamics-warning">
          <div className="text-[11px] uppercase tracking-wide text-dynamics-textMuted">Pending (12h)</div>
          <div className="text-xl font-semibold text-dynamics-warning mt-0.5">{pendingCount}</div>
          <div className="text-[11px] text-dynamics-textMuted">Rs. {pendingValue.toFixed(2)}</div>
        </div>
        <div className="dynamics-card p-3">
          <div className="text-[11px] uppercase tracking-wide text-dynamics-textMuted">Queued / Printing</div>
          <div className="text-xl font-semibold text-dynamics-blue mt-0.5">{printingCount}</div>
          <div className="text-[11px] text-dynamics-textMuted">Last 12h spool queue</div>
        </div>
        <div className={`dynamics-card p-3 ${failedCount > 0 ? 'border-l-4 border-l-dynamics-danger bg-dynamics-dangerBg/30' : ''}`}>
          <div className="text-[11px] uppercase tracking-wide text-dynamics-textMuted">Failed (12h)</div>
          <div className={`text-xl font-semibold mt-0.5 ${failedCount > 0 ? 'text-dynamics-danger' : 'text-dynamics-text'}`}>
            {failedCount}
          </div>
          <div className="text-[11px] text-dynamics-textMuted">Requires attention</div>
        </div>
        <div className="dynamics-card p-3">
          <div className="text-[11px] uppercase tracking-wide text-dynamics-textMuted">Completed (12h)</div>
          <div className="text-xl font-semibold text-dynamics-success mt-0.5">{completed12hCount}</div>
          <div className="text-[11px] text-dynamics-textMuted">Printed in last 12h</div>
        </div>
        <div className="dynamics-card p-3 flex items-center justify-between col-span-2 sm:col-span-1">
          <div>
            <div className="text-[11px] uppercase tracking-wide text-dynamics-textMuted">Arrival Chime</div>
            <div className="text-xs text-dynamics-textMuted mt-0.5">Sound alert</div>
          </div>
          <button
            type="button"
            onClick={() => setSoundEnabled(!soundEnabled)}
            className={soundEnabled ? 'dynamics-btn-primary py-1 px-2.5 text-xs' : 'dynamics-btn-secondary py-1 px-2.5 text-xs'}
          >
            <FontAwesomeIcon icon={faVolumeHigh} />
            <span>{soundEnabled ? 'ON' : 'OFF'}</span>
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOverZone(true);
          }}
          onDragLeave={() => setDragOverZone(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOverZone(false);
            const f = e.dataTransfer.files?.[0];
            if (f) void handleDroppedReupload(f);
          }}
          className={`flex-1 min-w-[260px] px-3.5 py-2 border-2 border-dashed rounded-dynamics flex flex-wrap items-center justify-between gap-2 text-xs transition ${
            dragOverZone
              ? 'border-dynamics-blue bg-dynamics-blueLight/30'
              : heldCount > 0
              ? 'border-[#8764B8] bg-[#8764B8]/10'
              : 'border-dynamics-border bg-dynamics-surface'
          }`}
        >
          <div className="flex items-center gap-2">
            <FontAwesomeIcon icon={reuploading ? faSpinner : faUpload} spin={reuploading} className="text-dynamics-blue" />
            <span>
              <strong>Edited File Dropzone:</strong> Drag &amp; drop edited PDF/file here to auto-match &amp; resume job
              {heldCount > 0 ? ` (${heldCount} job on hold)` : ''}.
            </span>
          </div>
          <label className="dynamics-btn-secondary py-1 px-2.5 text-xs cursor-pointer">
            <span>Browse Edited File</span>
            <input
              type="file"
              accept="application/pdf,.pdf,image/*,.doc,.docx,.ppt,.pptx"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleDroppedReupload(f);
                e.target.value = '';
              }}
            />
          </label>
        </div>

        <div className="relative">
          <button
            type="button"
            onClick={() => setShowToolConfig(!showToolConfig)}
            className="dynamics-btn-secondary py-2 px-3 text-xs"
          >
            <FontAwesomeIcon icon={faSliders} /> Queue Tools
          </button>
          {showToolConfig && (
            <div className="absolute right-0 mt-1 w-52 p-3 bg-white border border-dynamics-border rounded-dynamics shadow-lg z-20 space-y-2 text-xs">
              <div className="font-semibold text-dynamics-text">Show Queue Buttons</div>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={showPreviewBtn} onChange={() => toggleQueueTool('preview')} />
                <span>Preview Button</span>
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={showIdEditBtn} onChange={() => toggleQueueTool('edit')} />
                <span>ID Card / Edit Button</span>
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={showDownloadBtn} onChange={() => toggleQueueTool('download')} />
                <span>Download &amp; Hold Button</span>
              </label>
            </div>
          )}
        </div>
      </div>

      <DataGridTemplate
        columns={queueColumns}
        rows={queueStatusFilter === 'ALL' ? sortedActiveQueue : sortedActiveQueue.filter((j) => j.status === queueStatusFilter)}
        rowKey={(r) => r.job_id}
        loading={loading}
        emptyMessage="No pending or active print jobs in the last 12 hours."
        rowClassName={(r) =>
          r.status === 'PENDING_APPROVAL'
            ? 'bg-dynamics-warningBg/35 shadow-[inset_4px_0_0_#D83B01]'
            : r.status === 'HOLD_FOR_EDIT'
            ? 'bg-[#8764B8]/15 shadow-[inset_4px_0_0_#8764B8]'
            : r.status === 'FAILED'
            ? 'bg-dynamics-dangerBg/35 shadow-[inset_4px_0_0_#A4262C]'
            : ''
        }
        searchableText={(r) => `${r.customer_display_label} ${r.paper_size} ${r.assigned_printer_name ?? ''}`}
        searchPlaceholder="Search customer name or code..."
        filterControls={
          <select
            className="dynamics-input w-auto py-1.5 text-xs"
            value={queueStatusFilter}
            onChange={(e) => setQueueStatusFilter(e.target.value)}
          >
            <option value="ALL">All Queue Statuses (Pending Top)</option>
            <option value="PENDING_APPROVAL">PENDING_APPROVAL</option>
            <option value="HOLD_FOR_EDIT">HOLD_FOR_EDIT (Editing)</option>
            <option value="APPROVED">APPROVED</option>
            <option value="PRINTING">PRINTING</option>
            <option value="FAILED">FAILED</option>
          </select>
        }
      />

      <div>
        <h2 className="text-xs font-semibold uppercase tracking-wide text-dynamics-textMuted mb-2">
          Recent Completed / Cancelled Jobs (Last 12 Hours)
        </h2>
        <DataGridTemplate
          columns={historyColumns}
          rows={recentHistory}
          rowKey={(r) => r.id ?? r.job_id}
          loading={loading}
          emptyMessage="No completed or cancelled jobs in the last 12 hours."
          searchableText={(r) => `${r.customer_display_label} ${r.status} ${r.assigned_printer_name ?? ''}`}
          searchPlaceholder="Search last 12h history..."
        />
      </div>

      {/* Confirmation Dialog ONLY when cashier enters amount GREATER than actual job gross */}
      <ModalTemplate
        open={Boolean(overAmountConfirm)}
        title="Confirm Higher Amount"
        onClose={() => setOverAmountConfirm(null)}
        maxWidthClass="max-w-md"
      >
        {overAmountConfirm && (
          <div className="space-y-4 text-sm">
            <p className="text-dynamics-text">
              The entered amount{' '}
              <strong className="text-dynamics-warning">Rs. {overAmountConfirm.enteredAmount.toFixed(2)}</strong>{' '}
              is greater than the calculated actual amount{' '}
              <strong>Rs. {Number(overAmountConfirm.job.gross_amount).toFixed(2)}</strong> for{' '}
              <strong>{overAmountConfirm.job.customer_display_label}</strong>.
            </p>
            <p className="text-xs text-dynamics-textMuted">
              Are you sure you want to collect this higher amount and print immediately?
            </p>
            <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
              <button type="button" onClick={() => setOverAmountConfirm(null)} className="dynamics-btn-secondary">
                Cancel
              </button>
              <button
                type="button"
                disabled={busyJobId === overAmountConfirm.job.job_id}
                onClick={() =>
                  void executeApproval(
                    overAmountConfirm.job,
                    overAmountConfirm.enteredAmount,
                    overAmountConfirm.accountId,
                    true
                  )
                }
                className="dynamics-btn-primary"
              >
                <FontAwesomeIcon icon={faCheck} /> Yes, Confirm &amp; Print
              </button>
            </div>
          </div>
        )}
      </ModalTemplate>

      <ReverseJobModal
        job={reversingJob}
        token={token}
        onClose={() => setReversingJob(null)}
        onSuccess={(updatedJob) => {
          setReversingJob(null);
          if (updatedJob) applyJobStatePatch(updatedJob, false);
        }}
      />

      {/* Fallback Picker if operator renamed edited file and stripped PDF metadata */}
      <ModalTemplate
        open={Boolean(pendingManualAssignFile)}
        title="Match Edited File to Held Job"
        onClose={() => setPendingManualAssignFile(null)}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-3 text-xs">
          <p className="text-dynamics-textMuted">
            File <strong>{pendingManualAssignFile?.name}</strong> does not contain a job tag. Select which held/pending job to update:
          </p>
          <select
            className="dynamics-input"
            value={manualAssignJobId}
            onChange={(e) => setManualAssignJobId(e.target.value)}
          >
            {activeQueue
              .filter((j) => j.status === 'HOLD_FOR_EDIT' || j.status === 'PENDING_APPROVAL')
              .map((j) => (
                <option key={j.job_id} value={j.job_id}>
                  {j.customer_display_label} ({j.status})
                </option>
              ))}
          </select>
          <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
            <button type="button" onClick={() => setPendingManualAssignFile(null)} className="dynamics-btn-secondary">Cancel</button>
            <button
              type="button"
              onClick={() => {
                const target = activeQueue.find((j) => j.job_id === manualAssignJobId);
                const f = pendingManualAssignFile;
                setPendingManualAssignFile(null);
                if (target && f) void uploadAndReplaceJobFile(target, f, f.name);
              }}
              className="dynamics-btn-primary"
            >
              Upload &amp; Resume Job
            </button>
          </div>
        </div>
      </ModalTemplate>

      {/* Lightweight File Preview Modal */}
      <ModalTemplate
        open={Boolean(previewModal)}
        title={previewModal?.title ?? 'Document Preview'}
        onClose={() => setPreviewModal(null)}
        maxWidthClass="max-w-4xl"
      >
        {previewModal && (
          <div className="space-y-3">
            {previewModal.format === 'PDF' ? (
              <iframe src={previewModal.url} title={previewModal.filename} className="w-full h-[70vh] border border-dynamics-border rounded-dynamics" />
            ) : previewModal.format === 'IMAGE_JPEG' || previewModal.format === 'IMAGE_PNG' ? (
              <img src={previewModal.url} alt={previewModal.filename} className="max-h-[70vh] mx-auto rounded-dynamics border border-dynamics-border" />
            ) : (
              <div className="p-6 text-center space-y-3 text-xs">
                <p>Original office file (<strong>{previewModal.format}</strong>) cannot render inline in browser.</p>
                <a href={previewModal.url} download={previewModal.filename} className="dynamics-btn-primary inline-flex">
                  <FontAwesomeIcon icon={faDownload} /> Download Original File
                </a>
              </div>
            )}
          </div>
        )}
      </ModalTemplate>

      {/* Bank-Card 85.6 x 54 mm (2x4 Duplex A4) ID Card Studio */}
      <IdCardStudioModal
        open={Boolean(idCardEditTarget)}
        title={`ID Card Duplex Studio — ${idCardEditTarget?.job.customer_display_label ?? ''}`}
        shop={shop}
        initialSideUrls={idCardEditTarget?.pageUrls ?? []}
        onClose={() => setIdCardEditTarget(null)}
        onCompileAndApply={async (pdfBlob, totalPages, suggestedColor) => {
          if (!idCardEditTarget) return;
          const job = idCardEditTarget.job;
          setIdCardEditTarget(null);
          await uploadAndReplaceJobFile(job, pdfBlob, `idcard_${job.token_number}_duplex.pdf`, totalPages, true, suggestedColor);
        }}
      />

      {/* Active Download / Upload Transfer Progress Overlay */}
      <ModalTemplate
        open={Boolean(transferOverlay)}
        title={transferOverlay?.mode === 'DOWNLOADING' ? 'Downloading File' : 'Uploading Edited File'}
        onClose={() => undefined}
        maxWidthClass="max-w-md"
      >
        {transferOverlay && (
          <div className="py-3 space-y-3 text-center">
            <FontAwesomeIcon icon={faSpinner} spin className="text-3xl text-dynamics-blue" />
            <div className="text-sm font-semibold text-dynamics-text">{transferOverlay.title}</div>
            <div className="text-xs text-dynamics-textMuted">{transferOverlay.detail}</div>
            <div className="w-full h-1.5 bg-dynamics-rail rounded-full overflow-hidden">
              <div className="h-full w-2/3 bg-dynamics-blue animate-pulse rounded-full" />
            </div>
          </div>
        )}
      </ModalTemplate>
    </div>
  );
}

function ReverseJobModal({
  job,
  token,
  onClose,
  onSuccess
}: {
  job: QueueJobRow | null;
  token: string;
  onClose: () => void;
  onSuccess: (updatedJob?: Record<string, unknown>) => void;
}) {
  const [reason, setReason] = useState('');
  const [reopenJob, setReopenJob] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!job) return;
    setErr(null);
    setSaving(true);
    try {
      const res = await apiRequest<{ ok: true; job?: Record<string, unknown> }>(
        `/api/vendor/jobs/${job.job_id}/reverse`,
        {
          method: 'POST',
          token,
          body: { reason, reopen_job: reopenJob }
        }
      );
      setReason('');
      onSuccess(res.job);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Reversal failed.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalTemplate open={Boolean(job)} title={`Revert Collection: ${job?.customer_display_label ?? ''}`} onClose={onClose} maxWidthClass="max-w-md">
      <form onSubmit={handleSubmit} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <p className="text-xs text-dynamics-textMuted">
          Creates an equal-and-opposite REVERSAL voucher in your GL to undo a mistaken collection or wrong Cash/Bank account selection.
        </p>
        <div>
          <label className="text-xs font-semibold">Reversal Reason</label>
          <input required minLength={3} className="dynamics-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Wrong account selected" />
        </div>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={reopenJob} onChange={(e) => setReopenJob(e.target.checked)} />
          Reopen job to Pending Approval so I can immediately re-collect properly
        </label>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Reverting...' : 'Confirm Reversal'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}
