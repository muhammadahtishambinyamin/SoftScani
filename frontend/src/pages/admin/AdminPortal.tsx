import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faArrowsRotate,
  faBuilding,
  faCalendarDays,
  faChartLine,
  faCopy,
  faKey,
  faLayerGroup,
  faMoneyBillWave,
  faPenToSquare,
  faPlus,
  faRightFromBracket,
  faRotateLeft,
  faStore
} from '@fortawesome/free-solid-svg-icons';
import { CommandBarAction, CommandBarTemplate } from '../../components/templates/CommandBarTemplate';
import { DataGridColumn, DataGridTemplate } from '../../components/templates/DataGridTemplate';
import { DynamicsNavItem, DynamicsShellTemplate } from '../../components/templates/DynamicsShellTemplate';
import { ErrorAlertBanner } from '../../components/templates/ErrorAlertBanner';
import { ModalTemplate } from '../../components/templates/ModalTemplate';
import { apiRequest } from '../../lib/apiClient';
import { AdminModuleRouteKey, decodePortalToken, encodePortalRoute } from '../../lib/encryptedRouter';
import { supabase } from '../../lib/supabase';
import { PlatformAdminProfile } from './AdminLoginPage';

interface PlanRow {
  id: string;
  plan_code: string;
  plan_name: string;
  description: string | null;
  billing_cycle_days: number;
  base_monthly_fee: number;
  commission_percent: number;
  max_shops: number;
  max_users_per_shop: number;
  monthly_page_limit: number | null;
  allow_online_payments: boolean;
  allow_custom_branding: boolean;
  is_active: boolean;
}

interface VendorStatusRow {
  vendor_id: string;
  vendor_code: string;
  business_name: string;
  owner_name: string;
  plan_name: string | null;
  max_shops_allowed: number;
  active_shops_count: number;
  start_date: string | null;
  end_date: string | null;
  subscription_status: string | null;
  balance_amount: number | null;
  is_service_allowed: boolean;
}

interface ShopRow {
  id: string;
  vendor_id: string;
  shop_code: string;
  shop_name: string;
  qr_slug: string;
  agent_key_prefix: string;
  per_page_bw: number;
  per_page_color: number;
  is_active: boolean;
  tb_vendors?: { vendor_code: string; business_name: string };
}

interface VendorRow {
  id: string;
  vendor_code: string;
  business_name: string;
  owner_name: string;
  email: string | null;
  phone: string | null;
  city: string | null;
  current_plan_id: string | null;
  custom_max_shops: number | null;
  custom_monthly_fee: number | null;
  is_active: boolean;
  tb_platform_plans?: { plan_code: string; plan_name: string; max_shops: number; base_monthly_fee: number };
  tb_shops?: Array<{ id: string; shop_code: string; shop_name: string; is_active: boolean }>;
}

interface SubscriptionRow {
  id: string;
  vendor_id: string;
  plan_id: string;
  billing_cycle_label: string;
  agreed_amount: number;
  discount_amount: number;
  net_payable: number;
  paid_amount: number;
  balance_amount: number;
  start_date: string;
  end_date: string;
  grace_until: string | null;
  status: 'ACTIVE' | 'GRACE_PERIOD' | 'SUSPENDED' | 'EXPIRED' | 'CANCELLED';
  auto_lock_override: boolean;
  notes: string | null;
  tb_vendors?: { vendor_code: string; business_name: string };
  tb_platform_plans?: { plan_code: string; plan_name: string };
}

interface ReceivingLedgerRow {
  subscription_id: string;
  vendor_id: string;
  vendor_code: string;
  business_name: string;
  plan_name: string;
  billing_cycle_label: string;
  start_date: string;
  end_date: string;
  subscription_status: string;
  net_payable: number;
  paid_amount: number;
  subscription_balance_due: number;
  vendor_total_balance_due: number;
  active_payment_count: number;
}

interface PlatformPaymentRow {
  id: string;
  receipt_number: string;
  subscription_id: string;
  amount: number;
  payment_method: string;
  payment_reference: string | null;
  received_at: string;
  is_reversed: boolean;
  reversal_reason: string | null;
  tb_vendors?: { vendor_code: string; business_name: string };
  tb_vendor_subscriptions?: { billing_cycle_label: string };
}

interface OverviewKpis {
  totalVendors: number;
  activeSubscribedVendors: number;
  totalShops: number;
  activeShops: number;
  totalCollected: number;
  totalReceivableBalance: number;
}

interface AdminPortalProps {
  token: string;
  admin: PlatformAdminProfile;
  onLogout: () => void;
}

export function AdminPortal({ token, admin, onLogout }: AdminPortalProps) {
  const { token: routeToken } = useParams();
  const navigate = useNavigate();
  const activeKey = (decodePortalToken('admin', routeToken) ?? 'ADMIN_OVERVIEW') as AdminModuleRouteKey;

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [oneTimeSecretBanner, setOneTimeSecretBanner] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [paymentMethodFilter, setPaymentMethodFilter] = useState<string>('ALL');

  const [kpis, setKpis] = useState<OverviewKpis | null>(null);
  const [vendorStatuses, setVendorStatuses] = useState<VendorStatusRow[]>([]);
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [vendors, setVendors] = useState<VendorRow[]>([]);
  const [shops, setShops] = useState<ShopRow[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRow[]>([]);
  const [ledger, setLedger] = useState<ReceivingLedgerRow[]>([]);
  const [payments, setPayments] = useState<PlatformPaymentRow[]>([]);

  // Modal state
  const [onboardOpen, setOnboardOpen] = useState(false);
  const [editingVendor, setEditingVendor] = useState<VendorRow | null>(null);
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<PlanRow | null>(null);
  const [shopModalOpen, setShopModalOpen] = useState(false);
  const [editingShop, setEditingShop] = useState<ShopRow | null>(null);
  const [subModalOpen, setSubModalOpen] = useState(false);
  const [editingSub, setEditingSub] = useState<SubscriptionRow | null>(null);
  const [paymentModalSub, setPaymentModalSub] = useState<ReceivingLedgerRow | null>(null);
  const [reversingPayment, setReversingPayment] = useState<PlatformPaymentRow | null>(null);

  const loadAllData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [ov, pl, vn, sh, sb, rc] = await Promise.all([
        apiRequest<{ ok: true; kpis: OverviewKpis; vendorStatuses: VendorStatusRow[] }>('/api/admin/overview', { token }),
        apiRequest<{ ok: true; plans: PlanRow[] }>('/api/admin/plans', { token }),
        apiRequest<{ ok: true; vendors: VendorRow[] }>('/api/admin/vendors', { token }),
        apiRequest<{ ok: true; shops: ShopRow[] }>('/api/admin/shops', { token }),
        apiRequest<{ ok: true; subscriptions: SubscriptionRow[] }>('/api/admin/subscriptions', { token }),
        apiRequest<{ ok: true; ledger: ReceivingLedgerRow[]; payments: PlatformPaymentRow[] }>('/api/admin/receiving', { token })
      ]);
      setKpis(ov.kpis);
      setVendorStatuses(ov.vendorStatuses);
      setPlans(pl.plans);
      setVendors(vn.vendors);
      setShops(sh.shops);
      setSubscriptions(sb.subscriptions);
      setLedger(rc.ledger);
      setPayments(rc.payments);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Super-Admin data.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadAllData();
  }, [loadAllData]);

  async function handleSignOut() {
    await supabase.auth.signOut();
    onLogout();
    navigate('/fatima');
  }

  const navItems: DynamicsNavItem[] = [
    { key: 'ADMIN_OVERVIEW', label: 'Overview', to: encodePortalRoute('admin', 'ADMIN_OVERVIEW'), icon: faChartLine, active: activeKey === 'ADMIN_OVERVIEW' },
    { key: 'ADMIN_PLANS', label: 'Subscription Plans', to: encodePortalRoute('admin', 'ADMIN_PLANS'), icon: faLayerGroup, active: activeKey === 'ADMIN_PLANS' },
    { key: 'ADMIN_VENDORS', label: 'Vendors & Shops', to: encodePortalRoute('admin', 'ADMIN_VENDORS'), icon: faBuilding, active: activeKey === 'ADMIN_VENDORS' },
    { key: 'ADMIN_SUBSCRIPTIONS', label: 'Subscriptions', to: encodePortalRoute('admin', 'ADMIN_SUBSCRIPTIONS'), icon: faCalendarDays, active: activeKey === 'ADMIN_SUBSCRIPTIONS' },
    { key: 'ADMIN_RECEIVING_LEDGER', label: 'Receiving Ledger', to: encodePortalRoute('admin', 'ADMIN_RECEIVING_LEDGER'), icon: faMoneyBillWave, active: activeKey === 'ADMIN_RECEIVING_LEDGER' }
  ];

  const commandActions: CommandBarAction[] = [
    { key: 'refresh', label: 'Refresh', icon: faArrowsRotate, onClick: () => void loadAllData() },
    ...(activeKey === 'ADMIN_OVERVIEW' || activeKey === 'ADMIN_VENDORS'
      ? [{ key: 'onboard', label: 'Onboard Vendor', icon: faPlus, primary: true, onClick: () => setOnboardOpen(true) }]
      : []),
    ...(activeKey === 'ADMIN_PLANS'
      ? [{ key: 'new-plan', label: 'New Plan', icon: faPlus, primary: true, onClick: () => { setEditingPlan(null); setPlanModalOpen(true); } }]
      : []),
    ...(activeKey === 'ADMIN_VENDORS'
      ? [{ key: 'new-shop', label: 'Add Shop Branch', icon: faStore, onClick: () => { setEditingShop(null); setShopModalOpen(true); } }]
      : []),
    ...(activeKey === 'ADMIN_SUBSCRIPTIONS'
      ? [{ key: 'new-sub', label: 'New Billing Cycle', icon: faPlus, primary: true, onClick: () => { setEditingSub(null); setSubModalOpen(true); } }]
      : []),
    { key: 'logout', label: 'Sign Out', icon: faRightFromBracket, onClick: () => void handleSignOut() }
  ];

  const titleByKey: Record<AdminModuleRouteKey, { title: string; subtitle: string }> = {
    ADMIN_OVERVIEW: { title: 'Platform Executive Overview', subtitle: 'Live multi-tenant vendor health & receiving summary' },
    ADMIN_PLANS: { title: 'Subscription Plans', subtitle: 'Control plan pricing, multi-shop caps & feature entitlements' },
    ADMIN_VENDORS: { title: 'Vendors & Branch Shops', subtitle: 'Unified vendor onboarding plus separate vendor & shop maintenance' },
    ADMIN_SUBSCRIPTIONS: { title: 'Vendor Subscriptions', subtitle: 'Manual start/end dates, status overrides & billing cycles' },
    ADMIN_RECEIVING_LEDGER: { title: 'Platform Receiving Ledger', subtitle: 'Isolated platform receipts, partial/multi-payments & reversals' }
  };

  // Column definitions
  const overviewCols: DataGridColumn<VendorStatusRow>[] = [
    { key: 'code', header: 'Code', render: (r) => <span className="font-mono text-xs">{r.vendor_code}</span> },
    { key: 'biz', header: 'Business', render: (r) => <span className="font-medium">{r.business_name}</span> },
    { key: 'plan', header: 'Plan', render: (r) => r.plan_name ?? '—' },
    { key: 'shops', header: 'Shops', align: 'center', render: (r) => `${r.active_shops_count} / ${r.max_shops_allowed}` },
    { key: 'dates', header: 'Period', render: (r) => (r.start_date && r.end_date ? `${r.start_date} → ${r.end_date}` : 'No cycle') },
    {
      key: 'service',
      header: 'Status',
      render: (r) => (
        <span className={`px-2 py-0.5 text-xs font-semibold rounded-dynamics ${r.is_service_allowed ? 'bg-dynamics-successBg text-dynamics-success' : 'bg-dynamics-dangerBg text-dynamics-danger'}`}>
          {r.is_service_allowed ? 'ACTIVE' : r.subscription_status || 'LOCKED'}
        </span>
      )
    },
    { key: 'bal', header: 'Balance Due', align: 'right', render: (r) => `Rs. ${Number(r.balance_amount ?? 0).toFixed(2)}` }
  ];

  const planCols: DataGridColumn<PlanRow>[] = [
    { key: 'code', header: 'Code', render: (r) => <span className="font-mono text-xs">{r.plan_code}</span> },
    { key: 'name', header: 'Plan Name', render: (r) => <span className="font-medium">{r.plan_name}</span> },
    { key: 'fee', header: 'Monthly Fee', align: 'right', render: (r) => `Rs. ${Number(r.base_monthly_fee).toFixed(2)}` },
    { key: 'shops', header: 'Max Shops', align: 'center', render: (r) => r.max_shops },
    { key: 'users', header: 'Users/Shop', align: 'center', render: (r) => r.max_users_per_shop },
    { key: 'pages', header: 'Page Cap', align: 'center', render: (r) => r.monthly_page_limit ?? 'Unlimited' },
    { key: 'active', header: 'Active', render: (r) => (r.is_active ? 'Yes' : 'No') },
    {
      key: 'act',
      header: 'Edit',
      align: 'right',
      render: (r) => (
        <button type="button" onClick={() => { setEditingPlan(r); setPlanModalOpen(true); }} className="dynamics-btn-secondary py-1 px-2 text-xs">
          <FontAwesomeIcon icon={faPenToSquare} /> Edit
        </button>
      )
    }
  ];

  const vendorCols: DataGridColumn<VendorRow>[] = [
    { key: 'code', header: 'Code', render: (r) => <span className="font-mono text-xs">{r.vendor_code}</span> },
    { key: 'biz', header: 'Business', render: (r) => <span className="font-medium">{r.business_name}</span> },
    { key: 'owner', header: 'Owner', render: (r) => r.owner_name },
    { key: 'plan', header: 'Plan', render: (r) => r.tb_platform_plans?.plan_name ?? '—' },
    {
      key: 'fee',
      header: 'Vendor Price',
      align: 'right',
      render: (r) => {
        const eff = r.custom_monthly_fee ?? r.tb_platform_plans?.base_monthly_fee ?? 0;
        return (
          <span>
            Rs. {Number(eff).toFixed(2)}
            {r.custom_monthly_fee !== null && <span className="ml-1 text-[10px] text-dynamics-blue font-semibold">(Custom)</span>}
          </span>
        );
      }
    },
    { key: 'cap', header: 'Max Shops', align: 'center', render: (r) => r.custom_max_shops ?? r.tb_platform_plans?.max_shops ?? 1 },
    { key: 'active', header: 'Status', render: (r) => (r.is_active ? 'Active' : 'Disabled') },
    {
      key: 'act',
      header: 'Actions',
      align: 'right',
      render: (r) => (
        <button type="button" onClick={() => setEditingVendor(r)} className="dynamics-btn-secondary py-1 px-2 text-xs">
          <FontAwesomeIcon icon={faPenToSquare} /> Edit Vendor
        </button>
      )
    }
  ];

  const shopCols: DataGridColumn<ShopRow>[] = [
    { key: 'code', header: 'Shop Code', render: (r) => <span className="font-mono text-xs">{r.shop_code}</span> },
    { key: 'name', header: 'Shop Name', render: (r) => <span className="font-medium">{r.shop_name}</span> },
    { key: 'vendor', header: 'Vendor', render: (r) => r.tb_vendors?.business_name ?? r.vendor_id },
    { key: 'rates', header: 'B&W / Color', render: (r) => `Rs. ${r.per_page_bw} / ${r.per_page_color}` },
    { key: 'key', header: 'Agent Key', render: (r) => <span className="font-mono text-xs">{r.agent_key_prefix}***</span> },
    { key: 'active', header: 'Status', render: (r) => (r.is_active ? 'Active' : 'Disabled') },
    {
      key: 'act',
      header: 'Actions',
      align: 'right',
      render: (r) => (
        <div className="inline-flex gap-1.5">
          <button type="button" onClick={() => { setEditingShop(r); setShopModalOpen(true); }} className="dynamics-btn-secondary py-1 px-2 text-xs">
            <FontAwesomeIcon icon={faPenToSquare} /> Edit
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                const res = await apiRequest<{ ok: true; oneTimeAgentSecret: string }>(`/api/admin/shops/${r.id}/rotate-agent-key`, { method: 'POST', token });
                setOneTimeSecretBanner(`New Agent Key for ${r.shop_code}: ${res.oneTimeAgentSecret}`);
                await loadAllData();
              } catch (err) {
                setErrorMsg(err instanceof Error ? err.message : 'Failed to rotate agent key.');
              }
            }}
            className="dynamics-btn-secondary py-1 px-2 text-xs"
          >
            <FontAwesomeIcon icon={faKey} /> Rotate Key
          </button>
        </div>
      )
    }
  ];

  const subCols: DataGridColumn<SubscriptionRow>[] = [
    { key: 'vendor', header: 'Vendor', render: (r) => r.tb_vendors?.business_name ?? r.vendor_id },
    { key: 'cycle', header: 'Cycle', render: (r) => r.billing_cycle_label },
    { key: 'dates', header: 'Start → End', render: (r) => `${r.start_date} → ${r.end_date}` },
    { key: 'net', header: 'Net Payable', align: 'right', render: (r) => `Rs. ${Number(r.net_payable).toFixed(2)}` },
    { key: 'paid', header: 'Paid', align: 'right', render: (r) => `Rs. ${Number(r.paid_amount).toFixed(2)}` },
    { key: 'bal', header: 'Balance', align: 'right', render: (r) => <span className="font-semibold">Rs. {Number(r.balance_amount).toFixed(2)}</span> },
    { key: 'status', header: 'Status', render: (r) => r.status },
    {
      key: 'act',
      header: 'Edit',
      align: 'right',
      render: (r) => (
        <button type="button" onClick={() => { setEditingSub(r); setSubModalOpen(true); }} className="dynamics-btn-secondary py-1 px-2 text-xs">
          <FontAwesomeIcon icon={faPenToSquare} /> Edit Dates/Status
        </button>
      )
    }
  ];

  const ledgerCols: DataGridColumn<ReceivingLedgerRow>[] = [
    { key: 'vendor', header: 'Vendor', render: (r) => <span className="font-medium">{r.business_name} ({r.vendor_code})</span> },
    { key: 'cycle', header: 'Cycle', render: (r) => `${r.billing_cycle_label} (${r.start_date} → ${r.end_date})` },
    { key: 'net', header: 'Net Payable', align: 'right', render: (r) => `Rs. ${Number(r.net_payable).toFixed(2)}` },
    { key: 'paid', header: 'Paid', align: 'right', render: (r) => `Rs. ${Number(r.paid_amount).toFixed(2)}` },
    { key: 'subBal', header: 'Cycle Bal', align: 'right', render: (r) => `Rs. ${Number(r.subscription_balance_due).toFixed(2)}` },
    { key: 'venBal', header: 'Vendor Total Bal', align: 'right', render: (r) => <span className="font-semibold text-dynamics-warning">Rs. {Number(r.vendor_total_balance_due).toFixed(2)}</span> },
    {
      key: 'act',
      header: 'Collect',
      align: 'right',
      render: (r) => (
        <button type="button" onClick={() => setPaymentModalSub(r)} className="dynamics-btn-primary py-1 px-2 text-xs">
          <FontAwesomeIcon icon={faPlus} /> Record Payment
        </button>
      )
    }
  ];

  const paymentCols: DataGridColumn<PlatformPaymentRow>[] = [
    { key: 'rcpt', header: 'Receipt #', render: (r) => <span className="font-mono text-xs">{r.receipt_number}</span> },
    { key: 'vendor', header: 'Vendor', render: (r) => r.tb_vendors?.business_name ?? '—' },
    { key: 'cycle', header: 'Cycle', render: (r) => r.tb_vendor_subscriptions?.billing_cycle_label ?? '—' },
    { key: 'method', header: 'Method', render: (r) => r.payment_method },
    { key: 'ref', header: 'Ref #', render: (r) => r.payment_reference ?? '—' },
    { key: 'amt', header: 'Amount', align: 'right', render: (r) => <span className={r.amount < 0 ? 'text-dynamics-danger' : 'text-dynamics-success font-medium'}>Rs. {Number(r.amount).toFixed(2)}</span> },
    { key: 'rev', header: 'Status', render: (r) => (r.is_reversed ? 'Reversed' : r.payment_method === 'REVERSAL' ? 'Reversal Entry' : 'Posted') },
    {
      key: 'act',
      header: 'Action',
      align: 'right',
      render: (r) =>
        !r.is_reversed && r.payment_method !== 'REVERSAL' ? (
          <button type="button" onClick={() => setReversingPayment(r)} className="dynamics-btn-secondary py-1 px-2 text-xs">
            <FontAwesomeIcon icon={faRotateLeft} /> Reverse
          </button>
        ) : (
          <span className="text-xs text-dynamics-textMuted">—</span>
        )
    }
  ];

  return (
    <DynamicsShellTemplate
      appTitle="SoftScani"
      portalLabel="Super-Admin ERP"
      navItems={navItems}
      userLabel={admin.full_name}
      commandBar={<CommandBarTemplate title={titleByKey[activeKey].title} subtitle={titleByKey[activeKey].subtitle} actions={commandActions} />}
    >
      <div className="space-y-4">
        <ErrorAlertBanner title="Operation Error" message={errorMsg} onDismiss={() => setErrorMsg(null)} />

        {oneTimeSecretBanner && (
          <div className="dynamics-card p-3.5 bg-dynamics-blueLight border-dynamics-blue flex items-center justify-between gap-3 text-sm">
            <div>
              <strong className="text-dynamics-blueDark">One-Time Windows Agent Secret Key (Copy Now): </strong>
              <code className="font-mono bg-white px-2 py-0.5 rounded-dynamics border border-dynamics-borderStrong">{oneTimeSecretBanner}</code>
            </div>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(oneTimeSecretBanner);
              }}
              className="dynamics-btn-secondary py-1 px-2 text-xs shrink-0"
            >
              <FontAwesomeIcon icon={faCopy} /> Copy
            </button>
          </div>
        )}

        {activeKey === 'ADMIN_OVERVIEW' && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="dynamics-card p-3.5">
                <div className="text-xs text-dynamics-textMuted">Active Subscribed Vendors</div>
                <div className="text-xl font-semibold mt-1">{kpis ? `${kpis.activeSubscribedVendors} / ${kpis.totalVendors}` : '—'}</div>
              </div>
              <div className="dynamics-card p-3.5">
                <div className="text-xs text-dynamics-textMuted">Active Shops</div>
                <div className="text-xl font-semibold mt-1">{kpis ? `${kpis.activeShops} / ${kpis.totalShops}` : '—'}</div>
              </div>
              <div className="dynamics-card p-3.5">
                <div className="text-xs text-dynamics-textMuted">Platform Collected</div>
                <div className="text-xl font-semibold text-dynamics-success mt-1">{kpis ? `Rs. ${kpis.totalCollected.toFixed(2)}` : '—'}</div>
              </div>
              <div className="dynamics-card p-3.5">
                <div className="text-xs text-dynamics-textMuted">Vendor Balance Due</div>
                <div className="text-xl font-semibold text-dynamics-warning mt-1">{kpis ? `Rs. ${kpis.totalReceivableBalance.toFixed(2)}` : '—'}</div>
              </div>
            </div>
            <DataGridTemplate
              columns={overviewCols}
              rows={statusFilter === 'ALL' ? vendorStatuses : vendorStatuses.filter((v) => (statusFilter === 'ACTIVE' ? v.is_service_allowed : !v.is_service_allowed))}
              rowKey={(r) => r.vendor_id}
              loading={loading}
              emptyMessage="No vendors onboarded yet."
              searchableText={(r) => `${r.vendor_code} ${r.business_name} ${r.owner_name} ${r.plan_name ?? ''}`}
              searchPlaceholder="Search vendor, code, owner..."
              filterControls={
                <select className="dynamics-input w-auto py-1 text-xs" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="ALL">All Statuses</option>
                  <option value="ACTIVE">Active Service Only</option>
                  <option value="LOCKED">Locked / Expired</option>
                </select>
              }
            />
          </>
        )}

        {activeKey === 'ADMIN_PLANS' && (
          <DataGridTemplate
            columns={planCols}
            rows={plans}
            rowKey={(r) => r.id}
            loading={loading}
            searchableText={(r) => `${r.plan_code} ${r.plan_name}`}
            searchPlaceholder="Search plan code or name..."
          />
        )}

        {activeKey === 'ADMIN_VENDORS' && (
          <div className="space-y-5">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wide text-dynamics-textMuted mb-2">Registered Vendors</h2>
              <DataGridTemplate
                columns={vendorCols}
                rows={vendors}
                rowKey={(r) => r.id}
                loading={loading}
                emptyMessage="No vendors found."
                searchableText={(r) => `${r.vendor_code} ${r.business_name} ${r.owner_name} ${r.city ?? ''} ${r.email ?? ''}`}
                searchPlaceholder="Search vendor code, business, owner, city..."
              />
            </div>
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wide text-dynamics-textMuted mb-2">Shop Branches &amp; Agent Keys</h2>
              <DataGridTemplate
                columns={shopCols}
                rows={shops}
                rowKey={(r) => r.id}
                loading={loading}
                emptyMessage="No shops found."
                searchableText={(r) => `${r.shop_code} ${r.shop_name} ${r.tb_vendors?.business_name ?? ''}`}
                searchPlaceholder="Search shop code, name, vendor..."
              />
            </div>
          </div>
        )}

        {activeKey === 'ADMIN_SUBSCRIPTIONS' && (
          <DataGridTemplate
            columns={subCols}
            rows={statusFilter === 'ALL' ? subscriptions : subscriptions.filter((s) => s.status === statusFilter)}
            rowKey={(r) => r.id}
            loading={loading}
            emptyMessage="No subscription cycles found."
            searchableText={(r) => `${r.tb_vendors?.business_name ?? ''} ${r.tb_vendors?.vendor_code ?? ''} ${r.billing_cycle_label} ${r.status}`}
            searchPlaceholder="Search vendor or billing cycle..."
            filterControls={
              <select className="dynamics-input w-auto py-1 text-xs" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="ALL">All Statuses</option>
                <option value="ACTIVE">ACTIVE</option>
                <option value="GRACE_PERIOD">GRACE_PERIOD</option>
                <option value="SUSPENDED">SUSPENDED</option>
                <option value="EXPIRED">EXPIRED</option>
              </select>
            }
          />
        )}

        {activeKey === 'ADMIN_RECEIVING_LEDGER' && (
          <div className="space-y-5">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wide text-dynamics-textMuted mb-2">Vendor Balances &amp; Subscriptions</h2>
              <DataGridTemplate
                columns={ledgerCols}
                rows={ledger}
                rowKey={(r) => r.subscription_id}
                loading={loading}
                emptyMessage="No active subscription balances."
                searchableText={(r) => `${r.business_name} ${r.vendor_code} ${r.billing_cycle_label} ${r.plan_name}`}
                searchPlaceholder="Search vendor or cycle..."
              />
            </div>
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wide text-dynamics-textMuted mb-2">Platform Payment &amp; Reversal History</h2>
              <DataGridTemplate
                columns={paymentCols}
                rows={paymentMethodFilter === 'ALL' ? payments : payments.filter((p) => p.payment_method === paymentMethodFilter)}
                rowKey={(r) => r.id}
                loading={loading}
                emptyMessage="No platform payments recorded yet."
                searchableText={(r) => `${r.receipt_number} ${r.tb_vendors?.business_name ?? ''} ${r.payment_reference ?? ''} ${r.payment_method}`}
                searchPlaceholder="Search receipt #, vendor, ref #..."
                filterControls={
                  <select className="dynamics-input w-auto py-1 text-xs" value={paymentMethodFilter} onChange={(e) => setPaymentMethodFilter(e.target.value)}>
                    <option value="ALL">All Methods</option>
                    <option value="CASH">CASH</option>
                    <option value="JAZZCASH">JAZZCASH</option>
                    <option value="EASYPAISA">EASYPAISA</option>
                    <option value="BANK_TRANSFER">BANK_TRANSFER</option>
                    <option value="REVERSAL">REVERSAL</option>
                  </select>
                }
              />
            </div>
          </div>
        )}
      </div>

      {/* Unified Onboarding Modal */}
      <OnboardVendorModal
        open={onboardOpen}
        plans={plans}
        token={token}
        onClose={() => setOnboardOpen(false)}
        onSuccess={async (rawSecret) => {
          setOnboardOpen(false);
          setOneTimeSecretBanner(rawSecret);
          await loadAllData();
        }}
      />

      {/* Separate Edit Vendor Modal */}
      <EditVendorModal
        vendor={editingVendor}
        plans={plans}
        token={token}
        onClose={() => setEditingVendor(null)}
        onSuccess={async () => {
          setEditingVendor(null);
          await loadAllData();
        }}
      />

      {/* Separate Plan Create/Edit Modal */}
      <PlanModal
        open={planModalOpen}
        plan={editingPlan}
        token={token}
        onClose={() => setPlanModalOpen(false)}
        onSuccess={async () => {
          setPlanModalOpen(false);
          await loadAllData();
        }}
      />

      {/* Separate Shop Branch Create/Edit Modal */}
      <ShopModal
        open={shopModalOpen}
        shop={editingShop}
        vendors={vendors}
        token={token}
        onClose={() => setShopModalOpen(false)}
        onSuccess={async (rawSecret) => {
          setShopModalOpen(false);
          if (rawSecret) setOneTimeSecretBanner(rawSecret);
          await loadAllData();
        }}
      />

      {/* Separate Subscription Manual Date/Status Modal */}
      <SubscriptionModal
        open={subModalOpen}
        sub={editingSub}
        vendors={vendors}
        plans={plans}
        token={token}
        onClose={() => setSubModalOpen(false)}
        onSuccess={async () => {
          setSubModalOpen(false);
          await loadAllData();
        }}
      />

      {/* Record Partial / Multi-Payment Modal */}
      <RecordPaymentModal
        ledgerRow={paymentModalSub}
        token={token}
        onClose={() => setPaymentModalSub(null)}
        onSuccess={async () => {
          setPaymentModalSub(null);
          await loadAllData();
        }}
      />

      {/* Reverse Payment Modal */}
      <ReversePaymentModal
        payment={reversingPayment}
        token={token}
        onClose={() => setReversingPayment(null)}
        onSuccess={async () => {
          setReversingPayment(null);
          await loadAllData();
        }}
      />
    </DynamicsShellTemplate>
  );
}

// ============================================================================
// SUB-MODALS (HUMANIZED, DIRECT FORMS USING REUSABLE ModalTemplate)
// ============================================================================

function OnboardVendorModal({
  open,
  plans,
  token,
  onClose,
  onSuccess
}: {
  open: boolean;
  plans: PlanRow[];
  token: string;
  onClose: () => void;
  onSuccess: (agentSecret: string) => Promise<void>;
}) {
  const defaultPlan = plans[0];
  const today = new Date().toISOString().slice(0, 10);
  const nextMonth = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

  const [businessName, setBusinessName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [city, setCity] = useState('');
  const [planId, setPlanId] = useState('');
  const [customFee, setCustomFee] = useState('');
  const [cycleLabel, setCycleLabel] = useState('Cycle 1');
  const [agreedAmount, setAgreedAmount] = useState('1500');
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(nextMonth);
  const [shopName, setShopName] = useState('');
  const [bwRate, setBwRate] = useState('5');
  const [colorRate, setColorRate] = useState('20');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (defaultPlan && !planId) {
      setPlanId(defaultPlan.id);
      setAgreedAmount(String(defaultPlan.base_monthly_fee));
    }
  }, [defaultPlan, planId]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setSaving(true);
    try {
      const res = await apiRequest<{ ok: true; oneTimeAgentSecret: string }>('/api/admin/vendors/onboard', {
        method: 'POST',
        token,
        body: {
          business_name: businessName,
          owner_name: ownerName,
          email,
          password,
          phone: phone || null,
          city: city || null,
          plan_id: planId,
          custom_monthly_fee: customFee.trim() !== '' ? Number(customFee) : null,
          subscription: {
            billing_cycle_label: cycleLabel,
            agreed_amount: Number(agreedAmount),
            discount_amount: 0,
            start_date: startDate,
            end_date: endDate,
            status: 'ACTIVE'
          },
          initial_shop: {
            shop_name: shopName,
            per_page_bw: Number(bwRate),
            per_page_color: Number(colorRate)
          }
        }
      });
      await onSuccess(res.oneTimeAgentSecret);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Onboarding failed.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalTemplate open={open} title="Unified Vendor Onboarding" subtitle="Auto-generates Vendor Code (VND-XXXX), First Shop Code (VND-XXXX-1), QR Slug & Agent Key" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-3 text-sm">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className="text-xs font-semibold">Business Name</label><input required className="dynamics-input" value={businessName} onChange={(e) => setBusinessName(e.target.value)} placeholder="Alpha Copy Center" /></div>
          <div><label className="text-xs font-semibold">Owner Name</label><input required className="dynamics-input" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Login Email</label><input required type="email" className="dynamics-input" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Initial Password (min 8)</label><input required type="password" minLength={8} className="dynamics-input" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Phone</label><input className="dynamics-input" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">City</label><input className="dynamics-input" value={city} onChange={(e) => setCity(e.target.value)} /></div>
          <div>
            <label className="text-xs font-semibold">Subscription Plan</label>
            <select className="dynamics-input" value={planId} onChange={(e) => {
              setPlanId(e.target.value);
              const found = plans.find((p) => p.id === e.target.value);
              if (found && customFee.trim() === '') setAgreedAmount(String(found.base_monthly_fee));
            }}>
              {plans.map((p) => <option key={p.id} value={p.id}>{p.plan_name} (Rs. {p.base_monthly_fee} / Max {p.max_shops} shops)</option>)}
            </select>
          </div>
          <div><label className="text-xs font-semibold">Vendor Custom Price Override (Optional)</label><input type="number" step="0.01" min={0} className="dynamics-input" value={customFee} onChange={(e) => {
            setCustomFee(e.target.value);
            if (e.target.value.trim() !== '') setAgreedAmount(e.target.value);
          }} placeholder="Leave blank for plan default" /></div>
          <div><label className="text-xs font-semibold">Cycle Label</label><input required className="dynamics-input" value={cycleLabel} onChange={(e) => setCycleLabel(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Agreed Fee (Rs.)</label><input required type="number" step="0.01" className="dynamics-input" value={agreedAmount} onChange={(e) => setAgreedAmount(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Start Date (Manual)</label><input required type="date" className="dynamics-input" value={startDate} onChange={(e) => setStartDate(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">End Date (Manual)</label><input required type="date" className="dynamics-input" value={endDate} onChange={(e) => setEndDate(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">First Shop Name</label><input required className="dynamics-input" value={shopName} onChange={(e) => setShopName(e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-2">
            <div><label className="text-xs font-semibold">B&amp;W Rate</label><input required type="number" step="0.01" className="dynamics-input" value={bwRate} onChange={(e) => setBwRate(e.target.value)} /></div>
            <div><label className="text-xs font-semibold">Color Rate</label><input required type="number" step="0.01" className="dynamics-input" value={colorRate} onChange={(e) => setColorRate(e.target.value)} /></div>
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Onboarding...' : 'Create Vendor & Shop'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}

function EditVendorModal({
  vendor,
  plans,
  token,
  onClose,
  onSuccess
}: {
  vendor: VendorRow | null;
  plans: PlanRow[];
  token: string;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}) {
  const [businessName, setBusinessName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [planId, setPlanId] = useState('');
  const [customMaxShops, setCustomMaxShops] = useState('');
  const [customMonthlyFee, setCustomMonthlyFee] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (vendor) {
      setBusinessName(vendor.business_name);
      setOwnerName(vendor.owner_name);
      setPlanId(vendor.current_plan_id ?? '');
      setCustomMaxShops(vendor.custom_max_shops ? String(vendor.custom_max_shops) : '');
      setCustomMonthlyFee(vendor.custom_monthly_fee !== null && vendor.custom_monthly_fee !== undefined ? String(vendor.custom_monthly_fee) : '');
      setIsActive(vendor.is_active);
    }
  }, [vendor]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!vendor) return;
    setErr(null);
    setSaving(true);
    try {
      await apiRequest(`/api/admin/vendors/${vendor.id}`, {
        method: 'PATCH',
        token,
        body: {
          business_name: businessName,
          owner_name: ownerName,
          current_plan_id: planId,
          custom_max_shops: customMaxShops ? Number(customMaxShops) : null,
          custom_monthly_fee: customMonthlyFee.trim() !== '' ? Number(customMonthlyFee) : null,
          is_active: isActive
        }
      });
      await onSuccess();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Update failed.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalTemplate open={Boolean(vendor)} title={`Edit Vendor: ${vendor?.vendor_code ?? ''}`} onClose={onClose} maxWidthClass="max-w-lg">
      <form onSubmit={handleSubmit} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <div><label className="text-xs font-semibold">Business Name</label><input required className="dynamics-input" value={businessName} onChange={(e) => setBusinessName(e.target.value)} /></div>
        <div><label className="text-xs font-semibold">Owner Name</label><input required className="dynamics-input" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} /></div>
        <div>
          <label className="text-xs font-semibold">Plan</label>
          <select className="dynamics-input" value={planId} onChange={(e) => setPlanId(e.target.value)}>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.plan_name} (Default Rs. {p.base_monthly_fee})</option>)}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="text-xs font-semibold">Custom Subscription Price (Rs.)</label><input type="number" step="0.01" min={0} className="dynamics-input" value={customMonthlyFee} onChange={(e) => setCustomMonthlyFee(e.target.value)} placeholder="Use plan default" /></div>
          <div><label className="text-xs font-semibold">Custom Max Shops Override</label><input type="number" min={1} className="dynamics-input" value={customMaxShops} onChange={(e) => setCustomMaxShops(e.target.value)} placeholder="Use plan default" /></div>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Vendor Active</label>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Saving...' : 'Save Vendor'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}

function PlanModal({
  open,
  plan,
  token,
  onClose,
  onSuccess
}: {
  open: boolean;
  plan: PlanRow | null;
  token: string;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}) {
  const [planCode, setPlanCode] = useState('');
  const [planName, setPlanName] = useState('');
  const [fee, setFee] = useState('0');
  const [maxShops, setMaxShops] = useState('1');
  const [maxUsers, setMaxUsers] = useState('3');
  const [pageLimit, setPageLimit] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setPlanCode(plan?.plan_code ?? '');
    setPlanName(plan?.plan_name ?? '');
    setFee(plan ? String(plan.base_monthly_fee) : '0');
    setMaxShops(plan ? String(plan.max_shops) : '1');
    setMaxUsers(plan ? String(plan.max_users_per_shop) : '3');
    setPageLimit(plan?.monthly_page_limit ? String(plan.monthly_page_limit) : '');
    setIsActive(plan ? plan.is_active : true);
  }, [plan, open]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setSaving(true);
    try {
      const body = {
        plan_code: planCode,
        plan_name: planName,
        base_monthly_fee: Number(fee),
        max_shops: Number(maxShops),
        max_users_per_shop: Number(maxUsers),
        monthly_page_limit: pageLimit ? Number(pageLimit) : null,
        is_active: isActive
      };
      if (plan) {
        await apiRequest(`/api/admin/plans/${plan.id}`, { method: 'PATCH', token, body });
      } else {
        await apiRequest('/api/admin/plans', { method: 'POST', token, body });
      }
      await onSuccess();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save plan.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalTemplate open={open} title={plan ? `Edit Plan: ${plan.plan_code}` : 'Create Subscription Plan'} onClose={onClose} maxWidthClass="max-w-lg">
      <form onSubmit={handleSubmit} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <div className="grid grid-cols-2 gap-3">
          <div><label className="text-xs font-semibold">Plan Code</label><input required disabled={Boolean(plan)} className="dynamics-input" value={planCode} onChange={(e) => setPlanCode(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Plan Name</label><input required className="dynamics-input" value={planName} onChange={(e) => setPlanName(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Monthly Fee (Rs.)</label><input required type="number" step="0.01" className="dynamics-input" value={fee} onChange={(e) => setFee(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Max Shops</label><input required type="number" min={1} className="dynamics-input" value={maxShops} onChange={(e) => setMaxShops(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Users / Shop</label><input required type="number" min={1} className="dynamics-input" value={maxUsers} onChange={(e) => setMaxUsers(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Page Cap (blank=Unlimited)</label><input type="number" min={1} className="dynamics-input" value={pageLimit} onChange={(e) => setPageLimit(e.target.value)} /></div>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Plan Active</label>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Saving...' : 'Save Plan'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}

function ShopModal({
  open,
  shop,
  vendors,
  token,
  onClose,
  onSuccess
}: {
  open: boolean;
  shop: ShopRow | null;
  vendors: VendorRow[];
  token: string;
  onClose: () => void;
  onSuccess: (rawSecret?: string) => Promise<void>;
}) {
  const [vendorId, setVendorId] = useState('');
  const [shopName, setShopName] = useState('');
  const [bwRate, setBwRate] = useState('5');
  const [colorRate, setColorRate] = useState('20');
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setVendorId(shop?.vendor_id ?? vendors[0]?.id ?? '');
    setShopName(shop?.shop_name ?? '');
    setBwRate(shop ? String(shop.per_page_bw) : '5');
    setColorRate(shop ? String(shop.per_page_color) : '20');
    setIsActive(shop ? shop.is_active : true);
  }, [shop, vendors, open]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setSaving(true);
    try {
      if (shop) {
        await apiRequest(`/api/admin/shops/${shop.id}`, {
          method: 'PATCH',
          token,
          body: {
            shop_name: shopName,
            per_page_bw: Number(bwRate),
            per_page_color: Number(colorRate),
            is_active: isActive
          }
        });
        await onSuccess();
      } else {
        const res = await apiRequest<{ ok: true; oneTimeAgentSecret: string }>('/api/admin/shops', {
          method: 'POST',
          token,
          body: {
            vendor_id: vendorId,
            shop_name: shopName,
            per_page_bw: Number(bwRate),
            per_page_color: Number(colorRate)
          }
        });
        await onSuccess(res.oneTimeAgentSecret);
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Shop save failed.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalTemplate open={open} title={shop ? `Edit Shop: ${shop.shop_code}` : 'Add Shop Branch'} subtitle={!shop ? 'Shop Code (<VENDOR_CODE>-N) & QR Slug are auto-generated' : undefined} onClose={onClose} maxWidthClass="max-w-lg">
      <form onSubmit={handleSubmit} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        {!shop && (
          <div>
            <label className="text-xs font-semibold">Vendor</label>
            <select required className="dynamics-input" value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
              {vendors.map((v) => <option key={v.id} value={v.id}>{v.business_name} ({v.vendor_code})</option>)}
            </select>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2"><label className="text-xs font-semibold">Shop Name</label><input required className="dynamics-input" value={shopName} onChange={(e) => setShopName(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">B&amp;W Rate</label><input required type="number" step="0.01" className="dynamics-input" value={bwRate} onChange={(e) => setBwRate(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Color Rate</label><input required type="number" step="0.01" className="dynamics-input" value={colorRate} onChange={(e) => setColorRate(e.target.value)} /></div>
        </div>
        {shop && (
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Shop Active</label>
        )}
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Saving...' : 'Save Shop'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}

function SubscriptionModal({
  open,
  sub,
  vendors,
  plans,
  token,
  onClose,
  onSuccess
}: {
  open: boolean;
  sub: SubscriptionRow | null;
  vendors: VendorRow[];
  plans: PlanRow[];
  token: string;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}) {
  const [vendorId, setVendorId] = useState('');
  const [planId, setPlanId] = useState('');
  const [cycleLabel, setCycleLabel] = useState('');
  const [agreedAmount, setAgreedAmount] = useState('1500');
  const [discountAmount, setDiscountAmount] = useState('0');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [status, setStatus] = useState<SubscriptionRow['status']>('ACTIVE');
  const [override, setOverride] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const today = new Date().toISOString().slice(0, 10);
    const nextMonth = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const initialVendor = sub ? vendors.find((v) => v.id === sub.vendor_id) : vendors[0];
    const initialPlanId = sub?.plan_id ?? initialVendor?.current_plan_id ?? plans[0]?.id ?? '';
    const initialPlan = plans.find((p) => p.id === initialPlanId);
    const effectiveFee = initialVendor?.custom_monthly_fee ?? initialPlan?.base_monthly_fee ?? 0;

    setVendorId(sub?.vendor_id ?? initialVendor?.id ?? '');
    setPlanId(initialPlanId);
    setCycleLabel(sub?.billing_cycle_label ?? 'Monthly Cycle');
    setAgreedAmount(sub ? String(sub.agreed_amount) : String(effectiveFee));
    setDiscountAmount(sub ? String(sub.discount_amount) : '0');
    setStartDate(sub?.start_date ?? today);
    setEndDate(sub?.end_date ?? nextMonth);
    setStatus(sub?.status ?? 'ACTIVE');
    setOverride(sub?.auto_lock_override ?? false);
  }, [sub, vendors, plans, open]);

  function resolveEffectiveFee(vId: string, pId: string): string {
    const v = vendors.find((x) => x.id === vId);
    const p = plans.find((x) => x.id === pId);
    const fee = v?.custom_monthly_fee ?? p?.base_monthly_fee ?? 0;
    return String(fee);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setSaving(true);
    try {
      const body = {
        vendor_id: vendorId,
        plan_id: planId,
        billing_cycle_label: cycleLabel,
        agreed_amount: Number(agreedAmount),
        discount_amount: Number(discountAmount),
        start_date: startDate,
        end_date: endDate,
        status,
        auto_lock_override: override
      };
      if (sub) {
        await apiRequest(`/api/admin/subscriptions/${sub.id}`, { method: 'PATCH', token, body });
      } else {
        await apiRequest('/api/admin/subscriptions', { method: 'POST', token, body });
      }
      await onSuccess();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Subscription save failed.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalTemplate open={open} title={sub ? 'Edit Subscription Dates & Status' : 'Create Vendor Billing Cycle'} subtitle="Dates are controlled manually by Super-Admin (unaffected by partial payments)" onClose={onClose} maxWidthClass="max-w-lg">
      <form onSubmit={handleSubmit} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        {!sub && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold">Vendor</label>
              <select className="dynamics-input" value={vendorId} onChange={(e) => {
                const nextV = e.target.value;
                setVendorId(nextV);
                const foundV = vendors.find((v) => v.id === nextV);
                const nextP = foundV?.current_plan_id ?? planId;
                if (foundV?.current_plan_id) setPlanId(foundV.current_plan_id);
                setAgreedAmount(resolveEffectiveFee(nextV, nextP));
              }}>
                {vendors.map((v) => <option key={v.id} value={v.id}>{v.business_name}</option>)}
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold">Plan</label>
              <select className="dynamics-input" value={planId} onChange={(e) => {
                const nextP = e.target.value;
                setPlanId(nextP);
                setAgreedAmount(resolveEffectiveFee(vendorId, nextP));
              }}>
                {plans.map((p) => <option key={p.id} value={p.id}>{p.plan_name}</option>)}
              </select>
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div><label className="text-xs font-semibold">Cycle Label</label><input required className="dynamics-input" value={cycleLabel} onChange={(e) => setCycleLabel(e.target.value)} /></div>
          <div>
            <label className="text-xs font-semibold">Status</label>
            <select className="dynamics-input" value={status} onChange={(e) => setStatus(e.target.value as SubscriptionRow['status'])}>
              <option value="ACTIVE">ACTIVE</option>
              <option value="GRACE_PERIOD">GRACE_PERIOD</option>
              <option value="SUSPENDED">SUSPENDED</option>
              <option value="EXPIRED">EXPIRED</option>
              <option value="CANCELLED">CANCELLED</option>
            </select>
          </div>
          <div><label className="text-xs font-semibold">Agreed Amount (Rs.)</label><input required type="number" step="0.01" className="dynamics-input" value={agreedAmount} onChange={(e) => setAgreedAmount(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Discount (Rs.)</label><input required type="number" step="0.01" className="dynamics-input" value={discountAmount} onChange={(e) => setDiscountAmount(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Start Date (Manual)</label><input required type="date" className="dynamics-input" value={startDate} onChange={(e) => setStartDate(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">End Date (Manual)</label><input required type="date" className="dynamics-input" value={endDate} onChange={(e) => setEndDate(e.target.value)} /></div>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> Auto-Lock Override (Allow printing regardless of end date)</label>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Saving...' : 'Save Subscription'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}

function RecordPaymentModal({
  ledgerRow,
  token,
  onClose,
  onSuccess
}: {
  ledgerRow: ReceivingLedgerRow | null;
  token: string;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}) {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('CASH');
  const [refNo, setRefNo] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (ledgerRow) {
      setAmount(String(Math.max(Number(ledgerRow.subscription_balance_due), 0)));
      setRefNo('');
      setNotes('');
    }
  }, [ledgerRow]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!ledgerRow) return;
    setErr(null);
    setSaving(true);
    try {
      await apiRequest('/api/admin/receiving/payments', {
        method: 'POST',
        token,
        body: {
          subscription_id: ledgerRow.subscription_id,
          amount: Number(amount),
          payment_method: method,
          payment_reference: refNo || null,
          notes: notes || null
        }
      });
      await onSuccess();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Payment recording failed.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalTemplate open={Boolean(ledgerRow)} title="Record Platform Subscription Receipt" subtitle={`Partial / Multi-Payment for ${ledgerRow?.business_name ?? ''} (${ledgerRow?.billing_cycle_label ?? ''})`} onClose={onClose} maxWidthClass="max-w-md">
      <form onSubmit={handleSubmit} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <div className="p-2.5 bg-dynamics-rail rounded-dynamics text-xs">
          Current Cycle Balance Due: <strong>Rs. {Number(ledgerRow?.subscription_balance_due ?? 0).toFixed(2)}</strong>
        </div>
        <div><label className="text-xs font-semibold">Amount Received (Rs.)</label><input required type="number" step="0.01" min="0.01" className="dynamics-input" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
        <div>
          <label className="text-xs font-semibold">Payment Method</label>
          <select className="dynamics-input" value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="CASH">CASH</option>
            <option value="JAZZCASH">JAZZCASH</option>
            <option value="EASYPAISA">EASYPAISA</option>
            <option value="BANK_TRANSFER">BANK_TRANSFER</option>
            <option value="CARD">CARD</option>
            <option value="ADJUSTMENT">ADJUSTMENT</option>
          </select>
        </div>
        <div><label className="text-xs font-semibold">Reference / Slip #</label><input className="dynamics-input" value={refNo} onChange={(e) => setRefNo(e.target.value)} /></div>
        <div><label className="text-xs font-semibold">Notes</label><input className="dynamics-input" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Recording...' : 'Post Receipt'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}

function ReversePaymentModal({
  payment,
  token,
  onClose,
  onSuccess
}: {
  payment: PlatformPaymentRow | null;
  token: string;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!payment) return;
    setErr(null);
    setSaving(true);
    try {
      await apiRequest(`/api/admin/receiving/payments/${payment.id}/reverse`, {
        method: 'POST',
        token,
        body: { reason }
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
    <ModalTemplate open={Boolean(payment)} title={`Reverse Payment ${payment?.receipt_number ?? ''}`} onClose={onClose} maxWidthClass="max-w-md">
      <form onSubmit={handleSubmit} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <p className="text-xs text-dynamics-textMuted">
          This posts an immutable reversal entry for <strong>Rs. {Number(payment?.amount ?? 0).toFixed(2)}</strong> and recalculates the vendor receivable balance.
        </p>
        <div><label className="text-xs font-semibold">Reason for Reversal</label><input required minLength={3} className="dynamics-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Entered wrong receipt amount" /></div>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Reversing...' : 'Confirm Reversal'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}
