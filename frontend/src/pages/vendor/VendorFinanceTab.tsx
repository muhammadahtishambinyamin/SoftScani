import React, { useCallback, useEffect, useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPlus, faRotateLeft, faSave } from '@fortawesome/free-solid-svg-icons';
import { DataGridColumn, DataGridTemplate } from '../../components/templates/DataGridTemplate';
import { ErrorAlertBanner } from '../../components/templates/ErrorAlertBanner';
import { ModalTemplate } from '../../components/templates/ModalTemplate';
import { apiRequest } from '../../lib/apiClient';
import {
  AccountMappingSetting,
  CoaAccount,
  DailyReportRow,
  MonthlyReportRow,
  PeakHourRow,
  VendorUserProfile,
  VoucherLedgerRow,
  WeeklyReportRow
} from './types';

interface VendorFinanceTabProps {
  mode: 'COA_MANAGEMENT' | 'ACCOUNT_MAPPING' | 'VOUCHER_ENTRY' | 'FINANCIAL_REPORTS';
  token: string;
  shopId: string;
  user: VendorUserProfile;
  coa: CoaAccount[];
  accountSettings: AccountMappingSetting[];
  onRefreshBootstrap: () => Promise<void>;
  refreshTrigger: number;
}

export function VendorFinanceTab({
  mode,
  token,
  shopId,
  user,
  coa,
  accountSettings,
  onRefreshBootstrap,
  refreshTrigger
}: VendorFinanceTabProps) {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [coaBalances, setCoaBalances] = useState<CoaAccount[]>([]);
  const [vouchers, setVouchers] = useState<VoucherLedgerRow[]>([]);
  const [daily, setDaily] = useState<DailyReportRow[]>([]);
  const [weekly, setWeekly] = useState<WeeklyReportRow[]>([]);
  const [monthly, setMonthly] = useState<MonthlyReportRow[]>([]);
  const [peakHours, setPeakHours] = useState<PeakHourRow[]>([]);
  const [reportView, setReportView] = useState<'DAILY' | 'WEEKLY' | 'MONTHLY' | 'PEAK'>('DAILY');
  const [coaCatFilter, setCoaCatFilter] = useState<string>('ALL');
  const [voucherTypeFilter, setVoucherTypeFilter] = useState<string>('ALL');
  const [voucherDateFilter, setVoucherDateFilter] = useState<string>('');

  const [coaModalOpen, setCoaModalOpen] = useState(false);
  const [editingCoa, setEditingCoa] = useState<CoaAccount | null>(null);
  const [voucherModalOpen, setVoucherModalOpen] = useState(false);
  const [reversingVoucher, setReversingVoucher] = useState<VoucherLedgerRow | null>(null);

  const loadModeData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      if (mode === 'COA_MANAGEMENT') {
        const res = await apiRequest<{ ok: true; accounts: CoaAccount[] }>('/api/vendor/coa', { token });
        setCoaBalances(res.accounts);
      } else if (mode === 'VOUCHER_ENTRY') {
        const res = await apiRequest<{ ok: true; vouchers: VoucherLedgerRow[] }>(
          `/api/vendor/vouchers?shopId=${encodeURIComponent(shopId)}`,
          { token }
        );
        setVouchers(res.vouchers);
      } else if (mode === 'FINANCIAL_REPORTS') {
        const res = await apiRequest<{
          ok: true;
          daily: DailyReportRow[];
          weekly: WeeklyReportRow[];
          monthly: MonthlyReportRow[];
          peakHours: PeakHourRow[];
        }>(`/api/vendor/reports?shopId=${encodeURIComponent(shopId)}`, { token });
        setDaily(res.daily);
        setWeekly(res.weekly);
        setMonthly(res.monthly);
        setPeakHours(res.peakHours);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load financial records.');
    } finally {
      setLoading(false);
    }
  }, [mode, shopId, token]);

  useEffect(() => {
    void loadModeData();
  }, [loadModeData, refreshTrigger]);

  const canReverseVoucher = user.is_owner || Boolean(user.permissions.VOUCHER_ENTRY?.can_reverse);

  const coaCols: DataGridColumn<CoaAccount>[] = [
    { key: 'code', header: 'Code', render: (r) => <span className="font-mono text-xs">{r.account_code}</span> },
    { key: 'name', header: 'Account Name', render: (r) => <span className="font-medium">{r.account_name}</span> },
    { key: 'cat', header: 'Category', render: (r) => r.account_category },
    { key: 'norm', header: 'Normal', render: (r) => r.normal_balance },
    { key: 'dr', header: 'Total Debit', align: 'right', render: (r) => `Rs. ${Number(r.total_debits ?? 0).toFixed(2)}` },
    { key: 'cr', header: 'Total Credit', align: 'right', render: (r) => `Rs. ${Number(r.total_credits ?? 0).toFixed(2)}` },
    { key: 'bal', header: 'Balance', align: 'right', render: (r) => <span className="font-semibold">Rs. {Number(r.current_balance ?? 0).toFixed(2)}</span> },
    {
      key: 'edit',
      header: 'Edit',
      align: 'right',
      render: (r) => (
        <button type="button" onClick={() => { setEditingCoa(r); setCoaModalOpen(true); }} className="dynamics-btn-secondary py-1 px-2 text-xs">
          Edit
        </button>
      )
    }
  ];

  const voucherCols: DataGridColumn<VoucherLedgerRow>[] = [
    { key: 'no', header: 'Voucher #', render: (r) => <span className="font-mono text-xs">{r.voucher_no}</span> },
    { key: 'type', header: 'Type', render: (r) => <span className="text-xs font-semibold">{r.voucher_type}</span> },
    { key: 'date', header: 'Date', render: (r) => r.voucher_date },
    { key: 'cb', header: 'Cash / Bank', render: (r) => r.cash_bank_account },
    { key: 'cnt', header: 'Counter A/C', render: (r) => r.counter_account },
    { key: 'net', header: 'Net Amount', align: 'right', render: (r) => <span className="font-semibold">Rs. {Number(r.net_amount).toFixed(2)}</span> },
    { key: 'party', header: 'Party / Job', render: (r) => r.customer_display_label || r.party_name || '—' },
    { key: 'rev', header: 'State', render: (r) => (r.is_reversed ? 'Reversed' : r.voucher_type === 'REVERSAL' ? 'Reversal' : 'Posted') },
    {
      key: 'act',
      header: 'Action',
      align: 'right',
      render: (r) =>
        !r.is_reversed && r.voucher_type !== 'REVERSAL' && canReverseVoucher ? (
          <button type="button" onClick={() => setReversingVoucher(r)} className="dynamics-btn-secondary py-1 px-2 text-xs">
            <FontAwesomeIcon icon={faRotateLeft} /> Reverse
          </button>
        ) : (
          <span className="text-xs text-dynamics-textMuted">—</span>
        )
    }
  ];

  return (
    <div className="space-y-4">
      <ErrorAlertBanner title="Accounting Error" message={errorMsg} onDismiss={() => setErrorMsg(null)} />

      {mode === 'COA_MANAGEMENT' && (
        <>
          <div className="flex justify-between items-center">
            <p className="text-xs text-dynamics-textMuted">Single-level flat Chart of Accounts for Cash, Bank/Wallets, Income &amp; Expenses.</p>
            <button type="button" onClick={() => { setEditingCoa(null); setCoaModalOpen(true); }} className="dynamics-btn-primary text-xs">
              <FontAwesomeIcon icon={faPlus} /> Add Account
            </button>
          </div>
          <DataGridTemplate
            columns={coaCols}
            rows={coaCatFilter === 'ALL' ? coaBalances : coaBalances.filter((c) => c.account_category === coaCatFilter)}
            rowKey={(r) => r.account_id ?? r.account_code}
            loading={loading}
            searchableText={(r) => `${r.account_code} ${r.account_name} ${r.account_category}`}
            searchPlaceholder="Search account code or name..."
            filterControls={
              <select className="dynamics-input w-auto py-1 text-xs" value={coaCatFilter} onChange={(e) => setCoaCatFilter(e.target.value)}>
                <option value="ALL">All Categories</option>
                <option value="CASH">CASH</option>
                <option value="BANK_WALLET">BANK_WALLET</option>
                <option value="INCOME">INCOME</option>
                <option value="EXPENSE">EXPENSE</option>
              </select>
            }
          />
          <CoaModal
            open={coaModalOpen}
            account={editingCoa}
            token={token}
            onClose={() => setCoaModalOpen(false)}
            onSuccess={async () => {
              setCoaModalOpen(false);
              await Promise.all([loadModeData(), onRefreshBootstrap()]);
            }}
          />
        </>
      )}

      {mode === 'ACCOUNT_MAPPING' && (
        <AccountMappingPanel
          token={token}
          shopId={shopId}
          coa={coa}
          accountSettings={accountSettings}
          onSaved={onRefreshBootstrap}
        />
      )}

      {mode === 'VOUCHER_ENTRY' && (
        <>
          <div className="flex justify-between items-center">
            <p className="text-xs text-dynamics-textMuted">Single unified voucher screen for Receipt Vouchers (RV), Payment Vouchers (PV), Print Sales &amp; Reversals.</p>
            <button type="button" onClick={() => setVoucherModalOpen(true)} className="dynamics-btn-primary text-xs">
              <FontAwesomeIcon icon={faPlus} /> New Receipt / Payment Voucher
            </button>
          </div>
          <DataGridTemplate
            columns={voucherCols}
            rows={vouchers.filter(
              (v) =>
                (voucherTypeFilter === 'ALL' || v.voucher_type === voucherTypeFilter) &&
                (!voucherDateFilter || v.voucher_date === voucherDateFilter)
            )}
            rowKey={(r) => r.voucher_id}
            loading={loading}
            emptyMessage="No vouchers recorded yet."
            searchableText={(r) => `${r.voucher_no} ${r.cash_bank_account} ${r.counter_account} ${r.customer_display_label ?? ''} ${r.party_name ?? ''}`}
            searchPlaceholder="Search voucher #, account, party..."
            filterControls={
              <div className="flex flex-wrap gap-2">
                <select className="dynamics-input w-auto py-1 text-xs" value={voucherTypeFilter} onChange={(e) => setVoucherTypeFilter(e.target.value)}>
                  <option value="ALL">All Types</option>
                  <option value="PRINT_SALE">PRINT_SALE</option>
                  <option value="RECEIPT">RECEIPT (RV)</option>
                  <option value="PAYMENT">PAYMENT (PV)</option>
                  <option value="REVERSAL">REVERSAL</option>
                </select>
                <input type="date" className="dynamics-input w-auto py-1 text-xs" value={voucherDateFilter} onChange={(e) => setVoucherDateFilter(e.target.value)} />
                {voucherDateFilter && (
                  <button type="button" onClick={() => setVoucherDateFilter('')} className="dynamics-btn-secondary py-1 px-2 text-xs">
                    Clear Date
                  </button>
                )}
              </div>
            }
          />
          <VoucherModal
            open={voucherModalOpen}
            token={token}
            shopId={shopId}
            user={user}
            coa={coa}
            accountSettings={accountSettings}
            onClose={() => setVoucherModalOpen(false)}
            onSuccess={async () => {
              setVoucherModalOpen(false);
              await loadModeData();
            }}
          />
          <ReverseVoucherModal
            voucher={reversingVoucher}
            token={token}
            onClose={() => setReversingVoucher(null)}
            onSuccess={async () => {
              setReversingVoucher(null);
              await loadModeData();
            }}
          />
        </>
      )}

      {mode === 'FINANCIAL_REPORTS' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {(['DAILY', 'WEEKLY', 'MONTHLY', 'PEAK'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setReportView(tab)}
                className={reportView === tab ? 'dynamics-btn-primary text-xs' : 'dynamics-btn-secondary text-xs'}
              >
                {tab === 'PEAK' ? 'Peak Printing Hours' : `${tab.charAt(0)}${tab.slice(1).toLowerCase()} Summary`}
              </button>
            ))}
          </div>

          {reportView === 'DAILY' && (
            <DataGridTemplate
              loading={loading}
              rows={daily}
              rowKey={(r) => r.summary_date}
              columns={[
                { key: 'd', header: 'Date', render: (r) => r.summary_date },
                { key: 'j', header: 'Jobs', align: 'center', render: (r) => r.completed_jobs },
                { key: 'bw', header: 'B&W Pages', align: 'right', render: (r) => r.total_bw_pages },
                { key: 'cl', header: 'Color Pages', align: 'right', render: (r) => r.total_color_pages },
                { key: 'rc', header: 'Total Receipts', align: 'right', render: (r) => <span className="text-dynamics-success font-medium">Rs. {Number(r.total_receipts).toFixed(2)}</span> },
                { key: 'py', header: 'Total Payments', align: 'right', render: (r) => <span className="text-dynamics-danger">Rs. {Number(r.total_payments).toFixed(2)}</span> },
                { key: 'nt', header: 'Net Cashflow', align: 'right', render: (r) => <span className="font-semibold">Rs. {Number(r.net_cashflow).toFixed(2)}</span> }
              ]}
            />
          )}

          {reportView === 'WEEKLY' && (
            <DataGridTemplate
              loading={loading}
              rows={weekly}
              rowKey={(r) => r.week_start_date}
              columns={[
                { key: 'w', header: 'Week Starting', render: (r) => r.week_start_date },
                { key: 'j', header: 'Jobs', align: 'center', render: (r) => r.completed_jobs },
                { key: 'pg', header: 'Pages (B&W / Color)', render: (r) => `${r.total_bw_pages} / ${r.total_color_pages}` },
                { key: 'rc', header: 'Receipts', align: 'right', render: (r) => `Rs. ${Number(r.total_receipts).toFixed(2)}` },
                { key: 'py', header: 'Payments', align: 'right', render: (r) => `Rs. ${Number(r.total_payments).toFixed(2)}` },
                { key: 'nt', header: 'Net Cashflow', align: 'right', render: (r) => <span className="font-semibold">Rs. {Number(r.net_cashflow).toFixed(2)}</span> }
              ]}
            />
          )}

          {reportView === 'MONTHLY' && (
            <DataGridTemplate
              loading={loading}
              rows={monthly}
              rowKey={(r) => r.year_month}
              columns={[
                { key: 'm', header: 'Month', render: (r) => r.year_month },
                { key: 'j', header: 'Jobs', align: 'center', render: (r) => r.completed_jobs },
                { key: 'pg', header: 'Pages (B&W / Color)', render: (r) => `${r.total_bw_pages} / ${r.total_color_pages}` },
                { key: 'rc', header: 'Receipts', align: 'right', render: (r) => `Rs. ${Number(r.total_receipts).toFixed(2)}` },
                { key: 'py', header: 'Payments', align: 'right', render: (r) => `Rs. ${Number(r.total_payments).toFixed(2)}` },
                { key: 'nt', header: 'Net Cashflow', align: 'right', render: (r) => <span className="font-semibold">Rs. {Number(r.net_cashflow).toFixed(2)}</span> }
              ]}
            />
          )}

          {reportView === 'PEAK' && (
            <DataGridTemplate
              loading={loading}
              rows={peakHours}
              rowKey={(r) => `${r.day_of_week}-${r.hour_of_day}`}
              columns={[
                { key: 'day', header: 'Day', render: (r) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][r.day_of_week] ?? r.day_of_week },
                { key: 'hr', header: 'Hour', render: (r) => `${String(r.hour_of_day).padStart(2, '0')}:00 – ${String(r.hour_of_day).padStart(2, '0')}:59` },
                { key: 'sub', header: 'Submitted', align: 'center', render: (r) => r.total_jobs_submitted },
                { key: 'cmp', header: 'Printed', align: 'center', render: (r) => r.completed_jobs },
                { key: 'pg', header: 'Total Pages', align: 'right', render: (r) => r.total_pages_printed },
                { key: 'rev', header: 'Revenue', align: 'right', render: (r) => `Rs. ${Number(r.total_revenue).toFixed(2)}` }
              ]}
            />
          )}
        </div>
      )}
    </div>
  );
}

function AccountMappingPanel({
  token,
  shopId,
  coa,
  accountSettings,
  onSaved
}: {
  token: string;
  shopId: string;
  coa: CoaAccount[];
  accountSettings: AccountMappingSetting[];
  onSaved: () => Promise<void>;
}) {
  const existing = accountSettings.find((s) => s.shop_id === shopId) || accountSettings.find((s) => s.shop_id === null);
  const cashList = coa.filter((c) => c.account_category === 'CASH' || c.account_category === 'BANK_WALLET');
  const incomeList = coa.filter((c) => c.account_category === 'INCOME');
  const expenseList = coa.filter((c) => c.account_category === 'EXPENSE');

  const [incomeAcc, setIncomeAcc] = useState(existing?.default_income_account_id ?? '');
  const [colorIncomeAcc, setColorIncomeAcc] = useState(existing?.default_color_income_account_id ?? '');
  const [cashAcc, setCashAcc] = useState(existing?.default_cash_account_id ?? '');
  const [bankAcc, setBankAcc] = useState(existing?.default_bank_account_id ?? '');
  const [discAcc, setDiscAcc] = useState(existing?.default_discount_account_id ?? '');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setSavedMsg(null);
    setSaving(true);
    try {
      await apiRequest('/api/vendor/account-settings', {
        method: 'PUT',
        token,
        body: {
          shop_id: shopId,
          default_income_account_id: incomeAcc,
          default_color_income_account_id: colorIncomeAcc || null,
          default_cash_account_id: cashAcc,
          default_bank_account_id: bankAcc || null,
          default_discount_account_id: discAcc || null
        }
      });
      await onSaved();
      setSavedMsg('Account mapping saved successfully.');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save account mapping.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSave} className="dynamics-card p-5 max-w-2xl space-y-4">
      <h2 className="text-sm font-semibold">Default GL Account Mapping (Selected Shop)</h2>
      <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
      {savedMsg && <div className="p-2.5 bg-dynamics-successBg text-dynamics-success text-xs rounded-dynamics">{savedMsg}</div>}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="text-xs font-semibold">Default Main Print Income Account</label>
          <select required className="dynamics-input" value={incomeAcc} onChange={(e) => setIncomeAcc(e.target.value)}>
            {incomeList.map((a) => <option key={a.id} value={a.id}>{a.account_code} — {a.account_name}</option>)}
          </select>
        </div>
        <div>
          <label className="text-xs font-semibold">Color Print Income Account (Optional)</label>
          <select className="dynamics-input" value={colorIncomeAcc} onChange={(e) => setColorIncomeAcc(e.target.value)}>
            <option value="">Use Main Income</option>
            {incomeList.map((a) => <option key={a.id} value={a.id}>{a.account_code} — {a.account_name}</option>)}
          </select>
        </div>
        <div>
          <label className="text-xs font-semibold">Default Cash Account (Debited on Cash)</label>
          <select required className="dynamics-input" value={cashAcc} onChange={(e) => setCashAcc(e.target.value)}>
            {cashList.map((a) => <option key={a.id} value={a.id}>{a.account_code} — {a.account_name}</option>)}
          </select>
        </div>
        <div>
          <label className="text-xs font-semibold">Default Bank / Wallet Account</label>
          <select className="dynamics-input" value={bankAcc} onChange={(e) => setBankAcc(e.target.value)}>
            <option value="">None</option>
            {cashList.map((a) => <option key={a.id} value={a.id}>{a.account_code} — {a.account_name}</option>)}
          </select>
        </div>
        <div>
          <label className="text-xs font-semibold">Print Discount Allowed Account</label>
          <select className="dynamics-input" value={discAcc} onChange={(e) => setDiscAcc(e.target.value)}>
            <option value="">Net against Income directly</option>
            {expenseList.map((a) => <option key={a.id} value={a.id}>{a.account_code} — {a.account_name}</option>)}
          </select>
        </div>
      </div>
      <button type="submit" disabled={saving} className="dynamics-btn-primary">
        <FontAwesomeIcon icon={faSave} /> {saving ? 'Saving...' : 'Save Account Mapping'}
      </button>
    </form>
  );
}

function CoaModal({
  open,
  account,
  token,
  onClose,
  onSuccess
}: {
  open: boolean;
  account: CoaAccount | null;
  token: string;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<CoaAccount['account_category']>('EXPENSE');
  const [opening, setOpening] = useState('0');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setCode(account?.account_code ?? '');
    setName(account?.account_name ?? '');
    setCategory(account?.account_category ?? 'EXPENSE');
    setOpening(account ? String(account.opening_balance) : '0');
  }, [account, open]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setSaving(true);
    try {
      const id = account?.account_id ?? account?.id;
      if (id) {
        await apiRequest(`/api/vendor/coa/${id}`, {
          method: 'PATCH',
          token,
          body: { account_name: name, account_category: category, opening_balance: Number(opening) }
        });
      } else {
        await apiRequest('/api/vendor/coa', {
          method: 'POST',
          token,
          body: { account_code: code, account_name: name, account_category: category, opening_balance: Number(opening) }
        });
      }
      await onSuccess();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save COA account.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalTemplate open={open} title={account ? `Edit Account ${account.account_code}` : 'New Chart of Account'} onClose={onClose} maxWidthClass="max-w-md">
      <form onSubmit={handleSubmit} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <div><label className="text-xs font-semibold">Account Code</label><input required disabled={Boolean(account)} className="dynamics-input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="5030" /></div>
        <div><label className="text-xs font-semibold">Account Name</label><input required className="dynamics-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Electricity Expense" /></div>
        <div>
          <label className="text-xs font-semibold">Category</label>
          <select className="dynamics-input" value={category} onChange={(e) => setCategory(e.target.value as CoaAccount['account_category'])}>
            <option value="CASH">CASH</option>
            <option value="BANK_WALLET">BANK_WALLET</option>
            <option value="INCOME">INCOME</option>
            <option value="EXPENSE">EXPENSE</option>
            <option value="RECEIVABLE">RECEIVABLE</option>
            <option value="PAYABLE">PAYABLE</option>
            <option value="EQUITY">EQUITY</option>
          </select>
        </div>
        <div><label className="text-xs font-semibold">Opening Balance (Rs.)</label><input type="number" step="0.01" className="dynamics-input" value={opening} onChange={(e) => setOpening(e.target.value)} /></div>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Saving...' : 'Save Account'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}

function VoucherModal({
  open,
  token,
  shopId,
  user,
  coa,
  accountSettings,
  onClose,
  onSuccess
}: {
  open: boolean;
  token: string;
  shopId: string;
  user: VendorUserProfile;
  coa: CoaAccount[];
  accountSettings: AccountMappingSetting[];
  onClose: () => void;
  onSuccess: () => Promise<void>;
}) {
  const cashBankList = coa.filter((c) => c.account_category === 'CASH' || c.account_category === 'BANK_WALLET');
  const activeSettings = accountSettings.find((s) => s.shop_id === shopId) || accountSettings.find((s) => s.shop_id === null);

  const [voucherType, setVoucherType] = useState<'RECEIPT' | 'PAYMENT'>('PAYMENT');
  const [cashBankId, setCashBankId] = useState('');
  const [counterId, setCounterId] = useState('');
  const [amount, setAmount] = useState('');
  const [channel, setChannel] = useState('CASH');
  const [party, setParty] = useState('');
  const [narration, setNarration] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const counterOptions = coa.filter((c) =>
    voucherType === 'RECEIPT'
      ? ['INCOME', 'RECEIVABLE', 'EQUITY'].includes(c.account_category)
      : ['EXPENSE', 'PAYABLE', 'EQUITY'].includes(c.account_category)
  );

  useEffect(() => {
    setCashBankId(user.default_cash_account_id ?? activeSettings?.default_cash_account_id ?? cashBankList[0]?.id ?? '');
    setCounterId(counterOptions[0]?.id ?? '');
  }, [open, voucherType]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setSaving(true);
    try {
      await apiRequest('/api/vendor/vouchers', {
        method: 'POST',
        token,
        body: {
          shop_id: shopId,
          voucher_type: voucherType,
          cash_bank_account_id: cashBankId,
          counter_account_id: counterId,
          gross_amount: Number(amount),
          payment_channel: channel,
          party_name: party || null,
          narration: narration || null
        }
      });
      setAmount('');
      setParty('');
      setNarration('');
      await onSuccess();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Voucher entry failed.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalTemplate open={open} title="New Single Voucher (Receipt / Payment)" onClose={onClose} maxWidthClass="max-w-md">
      <form onSubmit={handleSubmit} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <div>
          <label className="text-xs font-semibold">Voucher Type</label>
          <select className="dynamics-input" value={voucherType} onChange={(e) => setVoucherType(e.target.value as 'RECEIPT' | 'PAYMENT')}>
            <option value="RECEIPT">Receipt Voucher (Cash/Bank Dr, Income Cr)</option>
            <option value="PAYMENT">Payment Voucher (Expense Dr, Cash/Bank Cr)</option>
          </select>
        </div>
        <div>
          <label className="text-xs font-semibold">{voucherType === 'RECEIPT' ? 'Debit Cash / Bank Account' : 'Credit Cash / Bank Account'}</label>
          <select required className="dynamics-input" value={cashBankId} onChange={(e) => setCashBankId(e.target.value)}>
            {cashBankList.map((a) => <option key={a.id} value={a.id}>{a.account_code} — {a.account_name}</option>)}
          </select>
        </div>
        <div>
          <label className="text-xs font-semibold">{voucherType === 'RECEIPT' ? 'Credit Income / Source Account' : 'Debit Expense / Target Account'}</label>
          <select required className="dynamics-input" value={counterId} onChange={(e) => setCounterId(e.target.value)}>
            {counterOptions.map((a) => <option key={a.id} value={a.id}>{a.account_code} — {a.account_name}</option>)}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="text-xs font-semibold">Amount (Rs.)</label><input required type="number" step="0.01" min="0.01" className="dynamics-input" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
          <div>
            <label className="text-xs font-semibold">Channel</label>
            <select className="dynamics-input" value={channel} onChange={(e) => setChannel(e.target.value)}>
              <option value="CASH">CASH</option>
              <option value="JAZZCASH">JAZZCASH</option>
              <option value="EASYPAISA">EASYPAISA</option>
              <option value="BANK_TRANSFER">BANK_TRANSFER</option>
              <option value="CARD">CARD</option>
            </select>
          </div>
        </div>
        <div><label className="text-xs font-semibold">Party Name (Optional)</label><input className="dynamics-input" value={party} onChange={(e) => setParty(e.target.value)} /></div>
        <div><label className="text-xs font-semibold">Narration / Description</label><input className="dynamics-input" value={narration} onChange={(e) => setNarration(e.target.value)} /></div>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Posting...' : 'Post Voucher to GL'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}

function ReverseVoucherModal({
  voucher,
  token,
  onClose,
  onSuccess
}: {
  voucher: VoucherLedgerRow | null;
  token: string;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!voucher) return;
    setErr(null);
    setSaving(true);
    try {
      await apiRequest(`/api/vendor/vouchers/${voucher.voucher_id}/reverse`, {
        method: 'POST',
        token,
        body: { reason, reopen_job: false }
      });
      setReason('');
      await onSuccess();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Reversal failed.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalTemplate open={Boolean(voucher)} title={`Reverse Voucher ${voucher?.voucher_no ?? ''}`} onClose={onClose} maxWidthClass="max-w-md">
      <form onSubmit={handleSubmit} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <div><label className="text-xs font-semibold">Reversal Reason</label><input required minLength={3} className="dynamics-input" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Reversing...' : 'Confirm Reversal'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}
