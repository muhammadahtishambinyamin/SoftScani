import { useCallback, useEffect, useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faCalendarDays,
  faChevronLeft,
  faChevronRight,
  faEye,
  faFileLines,
  faFilterCircleXmark,
  faMagnifyingGlass,
  faSpinner
} from '@fortawesome/free-solid-svg-icons';
import { ErrorAlertBanner } from '../../components/templates/ErrorAlertBanner';
import { ModalTemplate } from '../../components/templates/ModalTemplate';
import { apiRequest } from '../../lib/apiClient';

interface JobFileDetail {
  id: string;
  original_filename: string;
  source_format: string;
  stored_format: string;
  file_size_bytes: number;
  page_count: number;
  dpi_quality: number;
  storage_status: string;
  purged_at: string | null;
}

interface JobRecordRow {
  id: string;
  customer_display_label: string;
  token_number: number;
  status: string;
  payment_mode: string;
  payment_status: string;
  total_pages: number;
  bw_pages: number;
  color_pages: number;
  copies: number;
  is_color: boolean;
  is_duplex: boolean;
  paper_size: string;
  page_orientation: string;
  quality_preset: string;
  gross_amount: number;
  discount_amount: number;
  discount_reason: string | null;
  net_payable: number;
  paid_amount: number;
  assigned_printer_name: string | null;
  failure_reason: string | null;
  created_at: string;
  approved_at: string | null;
  printing_started_at: string | null;
  completed_at: string | null;
  tb_print_job_files?: JobFileDetail[];
  voucher_info?: {
    voucher_no: string;
    payment_channel: string;
    is_reversed: boolean;
  } | null;
}

interface RecordsSummary {
  totalJobs: number;
  completedJobs: number;
  pendingJobs: number;
  activePrintingJobs: number;
  failedJobs: number;
  cancelledOrReversedJobs: number;
  totalPagesPrinted: number;
  totalRequestedPages: number;
  colorJobs: number;
  bwJobs: number;
  totalGross: number;
  totalDiscount: number;
  totalNetCollected: number;
}

interface VendorHistory12hTabProps {
  token: string;
  shopId: string;
  refreshTrigger: number;
}

type DatePresetKey = 'ALL' | 'LAST_12H' | 'TODAY' | 'YESTERDAY' | 'LAST_7D' | 'THIS_MONTH' | 'CUSTOM';

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getPresetRange(preset: Exclude<DatePresetKey, 'CUSTOM'>): { from: string; to: string } {
  if (preset === 'ALL') return { from: '', to: '' };
  const now = new Date();
  if (preset === 'LAST_12H') {
    return {
      from: toLocalDateTimeInput(new Date(now.getTime() - 12 * 60 * 60 * 1000)),
      to: ''
    };
  }
  if (preset === 'TODAY') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    return { from: toLocalDateTimeInput(start), to: '' };
  }
  if (preset === 'YESTERDAY') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59);
    return { from: toLocalDateTimeInput(start), to: toLocalDateTimeInput(end) };
  }
  if (preset === 'LAST_7D') {
    return {
      from: toLocalDateTimeInput(new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)),
      to: ''
    };
  }
  // THIS_MONTH
  const startMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0);
  return { from: toLocalDateTimeInput(startMonth), to: '' };
}

function fmtDateTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString();
}

function fmtDuration(startIso: string | null, endIso: string | null): string {
  if (!startIso || !endIso) return '—';
  const secs = Math.max(0, Math.round((new Date(endIso).getTime() - new Date(startIso).getTime()) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return mins < 60 ? `${mins}m ${rem}s` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getStatusBadgeClass(status: string): string {
  if (status === 'COMPLETED') return 'bg-dynamics-successBg text-dynamics-success';
  if (status === 'PENDING_APPROVAL') return 'bg-dynamics-warning text-white';
  if (status === 'APPROVED' || status === 'PRINTING') return 'bg-dynamics-blueLight text-dynamics-blueDark';
  if (status === 'FAILED') return 'bg-dynamics-dangerBg text-dynamics-danger';
  return 'bg-dynamics-rail text-dynamics-textMuted';
}

const EMPTY_SUMMARY: RecordsSummary = {
  totalJobs: 0,
  completedJobs: 0,
  pendingJobs: 0,
  activePrintingJobs: 0,
  failedJobs: 0,
  cancelledOrReversedJobs: 0,
  totalPagesPrinted: 0,
  totalRequestedPages: 0,
  colorJobs: 0,
  bwJobs: 0,
  totalGross: 0,
  totalDiscount: 0,
  totalNetCollected: 0
};

export function VendorHistory12hTab({ token, shopId, refreshTrigger }: VendorHistory12hTabProps) {
  const [jobs, setJobs] = useState<JobRecordRow[]>([]);
  const [summary, setSummary] = useState<RecordsSummary>(EMPTY_SUMMARY);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters & Server-side Pagination State
  const [datePreset, setDatePreset] = useState<DatePresetKey>('ALL');
  const [fromLocal, setFromLocal] = useState<string>('');
  const [toLocal, setToLocal] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [colorFilter, setColorFilter] = useState<'ALL' | 'COLOR' | 'BW'>('ALL');
  const [sortOption, setSortOption] = useState<'created_at:desc' | 'created_at:asc' | 'net_payable:desc' | 'total_pages:desc'>('created_at:desc');
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(25);

  const [selectedJob, setSelectedJob] = useState<JobRecordRow | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [sortBy, sortDir] = sortOption.split(':') as ['created_at' | 'net_payable' | 'total_pages', 'asc' | 'desc'];
      const params = new URLSearchParams({
        shopId,
        status: statusFilter,
        colorMode: colorFilter,
        sortBy,
        sortDir,
        page: String(page),
        pageSize: String(pageSize)
      });

      if (fromLocal) {
        const d = new Date(fromLocal);
        if (!Number.isNaN(d.getTime())) params.set('from', d.toISOString());
      }
      if (toLocal) {
        const d = new Date(toLocal);
        if (!Number.isNaN(d.getTime())) params.set('to', d.toISOString());
      }
      if (debouncedSearch) {
        params.set('search', debouncedSearch);
      }

      const res = await apiRequest<{
        ok: true;
        page: number;
        pageSize: number;
        totalCount: number;
        totalPages: number;
        summary: RecordsSummary;
        jobs: JobRecordRow[];
      }>(`/api/vendor/jobs/records?${params.toString()}`, { token });

      setJobs(res.jobs);
      setSummary(res.summary);
      setTotalCount(res.totalCount);
      setTotalPages(res.totalPages);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load print job records.');
    } finally {
      setLoading(false);
    }
  }, [shopId, token, statusFilter, colorFilter, sortOption, page, pageSize, fromLocal, toLocal, debouncedSearch]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords, refreshTrigger]);

  function applyPreset(preset: Exclude<DatePresetKey, 'CUSTOM'>) {
    const range = getPresetRange(preset);
    setDatePreset(preset);
    setFromLocal(range.from);
    setToLocal(range.to);
    setPage(1);
  }

  function resetAllFilters() {
    setDatePreset('ALL');
    setFromLocal('');
    setToLocal('');
    setStatusFilter('ALL');
    setColorFilter('ALL');
    setSortOption('created_at:desc');
    setSearchInput('');
    setDebouncedSearch('');
    setPage(1);
  }

  const startRecord = totalCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const endRecord = Math.min(page * pageSize, totalCount);

  return (
    <div className="space-y-4">
      <ErrorAlertBanner title="Job Records Error" message={errorMsg} onDismiss={() => setErrorMsg(null)} />

      {/* Date/Time & Filter Control Panel */}
      <div className="dynamics-card p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-dynamics-textMuted inline-flex items-center gap-1 mr-1">
              <FontAwesomeIcon icon={faCalendarDays} /> Period:
            </span>
            {(
              [
                ['ALL', 'All Time'],
                ['LAST_12H', 'Last 12 Hours'],
                ['TODAY', 'Today'],
                ['YESTERDAY', 'Yesterday'],
                ['LAST_7D', 'Last 7 Days'],
                ['THIS_MONTH', 'This Month']
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => applyPreset(key)}
                className={
                  datePreset === key
                    ? 'dynamics-btn-primary py-1 px-2.5 text-xs'
                    : 'dynamics-btn-secondary py-1 px-2.5 text-xs'
                }
              >
                {label}
              </button>
            ))}
          </div>
          <button type="button" onClick={resetAllFilters} className="dynamics-btn-secondary py-1 px-2.5 text-xs">
            <FontAwesomeIcon icon={faFilterCircleXmark} /> Reset Filters
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end">
          <div>
            <label className="block text-[11px] font-semibold text-dynamics-textMuted mb-1">From Date &amp; Time</label>
            <input
              type="datetime-local"
              value={fromLocal}
              onChange={(e) => {
                setDatePreset('CUSTOM');
                setFromLocal(e.target.value);
                setPage(1);
              }}
              className="dynamics-input h-8 py-1 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-dynamics-textMuted mb-1">To Date &amp; Time</label>
            <input
              type="datetime-local"
              value={toLocal}
              onChange={(e) => {
                setDatePreset('CUSTOM');
                setToLocal(e.target.value);
                setPage(1);
              }}
              className="dynamics-input h-8 py-1 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-dynamics-textMuted mb-1">Job Status</label>
            <select
              className="dynamics-input h-8 py-1 text-xs"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="ALL">All Statuses</option>
              <option value="COMPLETED">COMPLETED</option>
              <option value="PENDING_APPROVAL">PENDING_APPROVAL</option>
              <option value="APPROVED">APPROVED</option>
              <option value="PRINTING">PRINTING</option>
              <option value="FAILED">FAILED</option>
              <option value="CANCELLED">CANCELLED</option>
              <option value="EXPIRED">EXPIRED</option>
              <option value="REVERSED">REVERSED</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-dynamics-textMuted mb-1">Color Mode</label>
            <select
              className="dynamics-input h-8 py-1 text-xs"
              value={colorFilter}
              onChange={(e) => {
                setColorFilter(e.target.value as 'ALL' | 'COLOR' | 'BW');
                setPage(1);
              }}
            >
              <option value="ALL">All (Color + B&amp;W)</option>
              <option value="BW">B&amp;W Only</option>
              <option value="COLOR">Color Only</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-dynamics-textMuted mb-1">Sort By</label>
            <select
              className="dynamics-input h-8 py-1 text-xs"
              value={sortOption}
              onChange={(e) => {
                setSortOption(e.target.value as typeof sortOption);
                setPage(1);
              }}
            >
              <option value="created_at:desc">Newest First</option>
              <option value="created_at:asc">Oldest First</option>
              <option value="net_payable:desc">Highest Amount</option>
              <option value="total_pages:desc">Most Pages</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-dynamics-textMuted mb-1">Search Records</label>
            <div className="relative">
              <FontAwesomeIcon
                icon={faMagnifyingGlass}
                className="w-3.5 h-3.5 text-dynamics-textMuted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Customer, code, printer..."
                className="dynamics-input h-8 py-1 pl-8 pr-2 text-xs"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Analytics KPI Summary Across Filtered Range */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="dynamics-card p-3">
          <div className="text-[11px] uppercase tracking-wide text-dynamics-textMuted">Total Matching Jobs</div>
          <div className="text-xl font-semibold mt-0.5">{summary.totalJobs}</div>
          <div className="text-[11px] text-dynamics-textMuted">
            Completed: {summary.completedJobs} · Pending: {summary.pendingJobs}
          </div>
        </div>
        <div className="dynamics-card p-3">
          <div className="text-[11px] uppercase tracking-wide text-dynamics-textMuted">Printed Sheets</div>
          <div className="text-xl font-semibold text-dynamics-blue mt-0.5">{summary.totalPagesPrinted}</div>
          <div className="text-[11px] text-dynamics-textMuted">
            Color: {summary.colorJobs} · B&amp;W: {summary.bwJobs} jobs
          </div>
        </div>
        <div className="dynamics-card p-3">
          <div className="text-[11px] uppercase tracking-wide text-dynamics-textMuted">Gross Paid Billed</div>
          <div className="text-xl font-semibold mt-0.5">Rs. {summary.totalGross.toFixed(2)}</div>
          <div className="text-[11px] text-dynamics-textMuted">Requested: {summary.totalRequestedPages} sheets</div>
        </div>
        <div className="dynamics-card p-3">
          <div className="text-[11px] uppercase tracking-wide text-dynamics-textMuted">Discounts Granted</div>
          <div className="text-xl font-semibold text-dynamics-warning mt-0.5">Rs. {summary.totalDiscount.toFixed(2)}</div>
          <div className="text-[11px] text-dynamics-textMuted">
            Failed: {summary.failedJobs} · Cancel/Rev: {summary.cancelledOrReversedJobs}
          </div>
        </div>
        <div className="dynamics-card p-3 border-l-4 border-l-dynamics-success col-span-2 lg:col-span-1">
          <div className="text-[11px] uppercase tracking-wide text-dynamics-textMuted">Net Revenue Collected</div>
          <div className="text-xl font-semibold text-dynamics-success mt-0.5">Rs. {summary.totalNetCollected.toFixed(2)}</div>
          <div className="text-[11px] text-dynamics-textMuted">
            Avg:{' '}
            {summary.completedJobs > 0
              ? `Rs. ${(summary.totalNetCollected / summary.completedJobs).toFixed(2)} / completed`
              : '—'}
          </div>
        </div>
      </div>

      {/* Server-Paginated Complete Data Grid */}
      <div className="dynamics-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="bg-dynamics-rail border-b border-dynamics-border text-xs font-semibold text-dynamics-textMuted uppercase tracking-wide">
                <th className="px-3.5 py-2.5 whitespace-nowrap">Date &amp; Time</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap">Customer - Code</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap">Specs &amp; Format</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap">Voucher / Channel</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap text-right">Gross / Disc</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap text-right">Net Paid</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap">Printer &amp; Status</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap text-right">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-dynamics-border">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-dynamics-textMuted">
                    <FontAwesomeIcon icon={faSpinner} spin className="mr-2 text-dynamics-blue" /> Loading complete job records...
                  </td>
                </tr>
              ) : jobs.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-dynamics-textMuted">
                    <FontAwesomeIcon icon={faFileLines} className="mr-2" /> No print jobs found for the selected date/time filters.
                  </td>
                </tr>
              ) : (
                jobs.map((r) => (
                  <tr
                    key={r.id}
                    className={`hover:bg-dynamics-canvas transition-colors ${
                      r.status === 'PENDING_APPROVAL'
                        ? 'bg-dynamics-warningBg/30 shadow-[inset_4px_0_0_#D83B01]'
                        : r.status === 'FAILED'
                        ? 'bg-dynamics-dangerBg/30 shadow-[inset_4px_0_0_#A4262C]'
                        : ''
                    }`}
                  >
                    <td className="px-3.5 py-2.5 text-xs whitespace-nowrap">
                      <div className="font-medium text-dynamics-text">{new Date(r.created_at).toLocaleDateString()}</div>
                      <div className="text-dynamics-textMuted">{new Date(r.created_at).toLocaleTimeString()}</div>
                    </td>
                    <td className="px-3.5 py-2.5 whitespace-nowrap">
                      <div className="font-semibold text-dynamics-text">{r.customer_display_label}</div>
                      <div className="text-[11px] text-dynamics-textMuted truncate max-w-[200px]">
                        {r.tb_print_job_files?.[0]?.original_filename ?? 'Document'}
                        {(r.tb_print_job_files?.length ?? 0) > 1 ? ` +${(r.tb_print_job_files?.length ?? 1) - 1}` : ''}
                      </div>
                    </td>
                    <td className="px-3.5 py-2.5 text-xs whitespace-nowrap">
                      <div className="font-medium">
                        {r.total_pages}p × {r.copies} · {r.is_color ? 'Color' : 'B&W'} · {r.paper_size}
                      </div>
                      <div className="text-dynamics-textMuted">
                        {r.bw_pages} B&amp;W / {r.color_pages} Color · {r.tb_print_job_files?.map((f) => f.source_format).join(', ') || 'PDF'}
                      </div>
                    </td>
                    <td className="px-3.5 py-2.5 text-xs whitespace-nowrap">
                      {r.voucher_info ? (
                        <div>
                          <div className="font-mono">{r.voucher_info.voucher_no}</div>
                          <div className="text-dynamics-textMuted">
                            {r.voucher_info.payment_channel}
                            {r.voucher_info.is_reversed ? ' (Reversed)' : ''}
                          </div>
                        </div>
                      ) : (
                        <span className="text-dynamics-textMuted">—</span>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 text-xs text-right whitespace-nowrap">
                      <div>Rs. {Number(r.gross_amount).toFixed(2)}</div>
                      {Number(r.discount_amount) > 0 && (
                        <div className="text-dynamics-success">-Rs. {Number(r.discount_amount).toFixed(2)}</div>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 text-xs text-right font-semibold whitespace-nowrap">
                      Rs. {Number(r.net_payable).toFixed(2)}
                    </td>
                    <td className="px-3.5 py-2.5 text-xs whitespace-nowrap">
                      <span className={`inline-block px-2 py-0.5 text-[10px] font-bold rounded-dynamics ${getStatusBadgeClass(r.status)}`}>
                        {r.status}
                      </span>
                      <div className="text-dynamics-textMuted mt-0.5">{r.assigned_printer_name ?? '—'}</div>
                    </td>
                    <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setSelectedJob(r)}
                        className="dynamics-btn-secondary py-1 px-2 text-xs"
                      >
                        <FontAwesomeIcon icon={faEye} /> Details
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Server Pagination Footer */}
        <div className="px-3.5 py-2.5 bg-dynamics-rail/50 border-t border-dynamics-border flex flex-wrap items-center justify-between gap-2 text-xs text-dynamics-textMuted">
          <div>
            Showing <strong>{startRecord}–{endRecord}</strong> of <strong>{totalCount}</strong> records
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5">
              <span>Rows:</span>
              <select
                className="dynamics-input w-auto py-1 text-xs"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </label>
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage(1)}
              className="dynamics-btn-secondary py-1 px-2 text-xs"
            >
              First
            </button>
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="dynamics-btn-secondary py-1 px-2 text-xs"
            >
              <FontAwesomeIcon icon={faChevronLeft} /> Prev
            </button>
            <span className="px-1 font-medium text-dynamics-text">
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="dynamics-btn-secondary py-1 px-2 text-xs"
            >
              Next <FontAwesomeIcon icon={faChevronRight} />
            </button>
            <button
              type="button"
              disabled={page >= totalPages || loading}
              onClick={() => setPage(totalPages)}
              className="dynamics-btn-secondary py-1 px-2 text-xs"
            >
              Last
            </button>
          </div>
        </div>
      </div>

      {/* Exact Audit Trail & File Details Modal */}
      <ModalTemplate
        open={Boolean(selectedJob)}
        title={`Job Track Record: ${selectedJob?.customer_display_label ?? ''}`}
        subtitle={`Job ID: ${selectedJob?.id ?? ''}`}
        onClose={() => setSelectedJob(null)}
        maxWidthClass="max-w-2xl"
      >
        {selectedJob && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-dynamics-rail rounded-dynamics">
              <div><strong>Status:</strong> {selectedJob.status} ({selectedJob.payment_status})</div>
              <div><strong>Printer:</strong> {selectedJob.assigned_printer_name ?? 'Not assigned'}</div>
              <div><strong>Specs:</strong> {selectedJob.total_pages}p ({selectedJob.bw_pages} B&amp;W / {selectedJob.color_pages} Color) × {selectedJob.copies}</div>
              <div><strong>Paper / Quality:</strong> {selectedJob.paper_size} · {selectedJob.page_orientation} · {selectedJob.quality_preset}</div>
              <div><strong>Gross / Discount:</strong> Rs. {Number(selectedJob.gross_amount).toFixed(2)} / Rs. {Number(selectedJob.discount_amount).toFixed(2)}</div>
              <div><strong>Net Paid:</strong> Rs. {Number(selectedJob.net_payable).toFixed(2)}</div>
              <div><strong>Voucher #:</strong> {selectedJob.voucher_info?.voucher_no ?? '—'} ({selectedJob.voucher_info?.payment_channel ?? '—'})</div>
              <div><strong>Discount Note:</strong> {selectedJob.discount_reason ?? '—'}</div>
            </div>

            {selectedJob.failure_reason && (
              <div className="p-2.5 bg-dynamics-dangerBg text-dynamics-danger rounded-dynamics">
                <strong>Failure / Cancel Reason:</strong> {selectedJob.failure_reason}
              </div>
            )}

            <div>
              <h3 className="font-semibold uppercase tracking-wide text-dynamics-textMuted mb-1.5">Lifecycle Timestamps</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border border-dynamics-border p-3 rounded-dynamics">
                <div><strong>Submitted:</strong> {fmtDateTime(selectedJob.created_at)}</div>
                <div><strong>Approved:</strong> {fmtDateTime(selectedJob.approved_at)}</div>
                <div><strong>Printing Started:</strong> {fmtDateTime(selectedJob.printing_started_at)}</div>
                <div><strong>Completed:</strong> {fmtDateTime(selectedJob.completed_at)}</div>
                <div className="sm:col-span-2 pt-1 border-t border-dynamics-border text-dynamics-textMuted">
                  <strong>Turnaround Time (Submit → Complete):</strong> {fmtDuration(selectedJob.created_at, selectedJob.completed_at)}
                </div>
              </div>
            </div>

            <div>
              <h3 className="font-semibold uppercase tracking-wide text-dynamics-textMuted mb-1.5">Uploaded Files &amp; Storage Purge Audit</h3>
              <div className="space-y-1.5">
                {(selectedJob.tb_print_job_files ?? []).map((f) => (
                  <div key={f.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5 border border-dynamics-border rounded-dynamics">
                    <div className="flex items-center gap-2">
                      <FontAwesomeIcon icon={faFileLines} className="text-dynamics-blue" />
                      <span className="font-medium">{f.original_filename}</span>
                      <span className="text-dynamics-textMuted">({f.source_format} → {f.stored_format}, {fmtBytes(f.file_size_bytes)}, {f.dpi_quality} DPI)</span>
                    </div>
                    <span className={`px-2 py-0.5 font-semibold rounded-dynamics ${f.storage_status === 'ACTIVE' ? 'bg-dynamics-blueLight text-dynamics-blueDark' : 'bg-dynamics-successBg text-dynamics-success'}`}>
                      Storage: {f.storage_status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </ModalTemplate>
    </div>
  );
}
