import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faCheck,
  faPenToSquare,
  faRotateLeft,
  faSpinner,
  faVolumeHigh,
  faXmark
} from '@fortawesome/free-solid-svg-icons';
import { DataGridColumn, DataGridTemplate } from '../../components/templates/DataGridTemplate';
import { ErrorAlertBanner } from '../../components/templates/ErrorAlertBanner';
import { ModalTemplate } from '../../components/templates/ModalTemplate';
import { apiRequest } from '../../lib/apiClient';
import { supabase } from '../../lib/supabase';
import { AccountMappingSetting, CoaAccount, QueueJobRow, VendorUserProfile } from './types';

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
  supportedPaperSizes?: string[];
  user: VendorUserProfile;
  coa: CoaAccount[];
  accountSettings: AccountMappingSetting[];
  refreshTrigger: number;
}

export function VendorQueueTab({
  token,
  shopId,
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

  const canApprove = user.is_owner || Boolean(user.permissions.JOB_APPROVAL?.can_approve);
  const canReject = user.is_owner || Boolean(user.permissions.JOB_REJECTION_REVERSAL?.can_edit);
  const canReverse = user.is_owner || Boolean(user.permissions.JOB_REJECTION_REVERSAL?.can_reverse);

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
    () => new Set(['PENDING_APPROVAL', 'APPROVED', 'PRINTING', 'FAILED']),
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

  const pendingCount = activeQueue.filter((j) => j.status === 'PENDING_APPROVAL').length;
  const printingCount = activeQueue.filter((j) => j.status === 'APPROVED' || j.status === 'PRINTING').length;
  const failedCount = activeQueue.filter((j) => j.status === 'FAILED').length;
  const pendingValue = activeQueue
    .filter((j) => j.status === 'PENDING_APPROVAL')
    .reduce((sum, j) => sum + Number(j.gross_amount), 0);

  // Priority Sorting: PENDING_APPROVAL always on top (FIFO), followed by FAILED, APPROVED, PRINTING in sequence
  const sortedActiveQueue = useMemo(() => {
    const rank = (status: string): number => {
      if (status === 'PENDING_APPROVAL') return 0;
      if (status === 'FAILED') return 1;
      if (status === 'APPROVED') return 2;
      if (status === 'PRINTING') return 3;
      return 4;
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
                : r.status === 'APPROVED' || r.status === 'PRINTING'
                ? 'bg-dynamics-blueLight text-dynamics-blueDark'
                : 'bg-dynamics-danger text-white'
            }`}
          >
            {r.status === 'PENDING_APPROVAL' ? 'PENDING APPROVAL' : r.status}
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
        return (
          <div className="inline-flex gap-1.5">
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
            {r.status === 'PENDING_APPROVAL' && canReject && (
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

      <DataGridTemplate
        columns={queueColumns}
        rows={queueStatusFilter === 'ALL' ? sortedActiveQueue : sortedActiveQueue.filter((j) => j.status === queueStatusFilter)}
        rowKey={(r) => r.job_id}
        loading={loading}
        emptyMessage="No pending or active print jobs in the last 12 hours."
        rowClassName={(r) =>
          r.status === 'PENDING_APPROVAL'
            ? 'bg-dynamics-warningBg/35 shadow-[inset_4px_0_0_#D83B01]'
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
