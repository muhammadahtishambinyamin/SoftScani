import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  faArrowsRotate,
  faBook,
  faChartLine,
  faClockRotateLeft,
  faDownload,
  faLink,
  faListCheck,
  faPrint,
  faReceipt,
  faRightFromBracket,
  faSliders,
  faUsers
} from '@fortawesome/free-solid-svg-icons';
import { CommandBarAction, CommandBarTemplate } from '../../components/templates/CommandBarTemplate';
import { DynamicsNavItem, DynamicsShellTemplate } from '../../components/templates/DynamicsShellTemplate';
import { ErrorAlertBanner } from '../../components/templates/ErrorAlertBanner';
import { decodePortalToken, encodePortalRoute, VendorModuleRouteKey } from '../../lib/encryptedRouter';
import { supabase } from '../../lib/supabase';
import { PRINT_AGENT_DOWNLOAD_LINKS, VendorBootstrapData } from './types';
import { VendorFinanceTab } from './VendorFinanceTab';
import { VendorHistory12hTab } from './VendorHistory12hTab';
import { VendorOpsAndRbacTab } from './VendorOpsAndRbacTab';
import { VendorQueueTab } from './VendorQueueTab';

interface VendorPortalProps {
  token: string;
  bootstrap: VendorBootstrapData;
  onRefreshBootstrap: () => Promise<void>;
  onLogout: () => void;
}

export function VendorPortal({
  token,
  bootstrap,
  onRefreshBootstrap,
  onLogout
}: VendorPortalProps) {
  const { token: routeToken } = useParams();
  const navigate = useNavigate();
  const { user, shops, subscription, coa, accountSettings } = bootstrap;

  const [selectedShopId, setSelectedShopId] = useState<string>(
    user.default_shop_id && shops.some((s) => s.id === user.default_shop_id)
      ? user.default_shop_id
      : shops[0]?.id ?? ''
  );
  const [refreshCounter, setRefreshCounter] = useState(0);

  const canView = (mod: string) => user.is_owner || Boolean(user.permissions[mod]?.can_view);

  const allNavItems: Array<DynamicsNavItem & { moduleKey: VendorModuleRouteKey; permKey: string }> = [
    { key: 'QUEUE_MONITOR', moduleKey: 'QUEUE_MONITOR', permKey: 'QUEUE_MONITOR', label: 'Print Queue', to: encodePortalRoute('vendor', 'QUEUE_MONITOR'), icon: faListCheck },
    { key: 'QUEUE_HISTORY_12H', moduleKey: 'QUEUE_HISTORY_12H', permKey: 'QUEUE_MONITOR', label: 'Job Records & History', to: encodePortalRoute('vendor', 'QUEUE_HISTORY_12H'), icon: faClockRotateLeft },
    { key: 'PRINTER_MANAGEMENT', moduleKey: 'PRINTER_MANAGEMENT', permKey: 'PRINTER_MANAGEMENT', label: 'Printers & Priority', to: encodePortalRoute('vendor', 'PRINTER_MANAGEMENT'), icon: faPrint },
    { key: 'VOUCHER_ENTRY', moduleKey: 'VOUCHER_ENTRY', permKey: 'VOUCHER_ENTRY', label: 'Vouchers (RV / PV)', to: encodePortalRoute('vendor', 'VOUCHER_ENTRY'), icon: faReceipt },
    { key: 'COA_MANAGEMENT', moduleKey: 'COA_MANAGEMENT', permKey: 'COA_MANAGEMENT', label: 'Chart of Accounts', to: encodePortalRoute('vendor', 'COA_MANAGEMENT'), icon: faBook },
    { key: 'ACCOUNT_MAPPING', moduleKey: 'ACCOUNT_MAPPING', permKey: 'ACCOUNT_MAPPING', label: 'Account Mapping', to: encodePortalRoute('vendor', 'ACCOUNT_MAPPING'), icon: faLink },
    { key: 'FINANCIAL_REPORTS', moduleKey: 'FINANCIAL_REPORTS', permKey: 'FINANCIAL_REPORTS', label: 'Financials & Peak', to: encodePortalRoute('vendor', 'FINANCIAL_REPORTS'), icon: faChartLine },
    { key: 'PRICING_SETTINGS', moduleKey: 'PRICING_SETTINGS', permKey: 'PRICING_SETTINGS', label: 'Rates & QR Poster', to: encodePortalRoute('vendor', 'PRICING_SETTINGS'), icon: faSliders },
    { key: 'USER_MANAGEMENT', moduleKey: 'USER_MANAGEMENT', permKey: 'USER_MANAGEMENT', label: 'Users & Rights', to: encodePortalRoute('vendor', 'USER_MANAGEMENT'), icon: faUsers }
  ];

  const visibleNavItems = allNavItems.filter((item) => canView(item.permKey));
  const decodedKey = decodePortalToken('vendor', routeToken) as VendorModuleRouteKey | null;
  const activeKey: VendorModuleRouteKey =
    decodedKey && visibleNavItems.some((n) => n.moduleKey === decodedKey)
      ? decodedKey
      : visibleNavItems[0]?.moduleKey ?? 'QUEUE_MONITOR';
  const activePermKey = visibleNavItems.find((i) => i.moduleKey === activeKey)?.permKey ?? activeKey;

  const navItems: DynamicsNavItem[] = visibleNavItems.map((item) => ({
    ...item,
    active: item.moduleKey === activeKey
  }));

  const currentShop = shops.find((s) => s.id === selectedShopId) ?? shops[0];
  const canSwitchShops = shops.length > 1 && (user.is_owner || user.allowed_shop_ids.length > 1);

  async function handleSignOut() {
    await supabase.auth.signOut();
    onLogout();
    navigate('/zzz');
  }

  const commandActions: CommandBarAction[] = [
    ...(user.is_owner
      ? [
          {
            key: 'download-agent',
            label: 'Download Print Agent',
            icon: faDownload,
            onClick: () =>
              window.open(PRINT_AGENT_DOWNLOAD_LINKS.directDownloadUrl, '_blank', 'noopener,noreferrer')
          }
        ]
      : []),
    { key: 'refresh', label: 'Refresh', icon: faArrowsRotate, onClick: () => setRefreshCounter((c) => c + 1) },
    { key: 'logout', label: 'Sign Out', icon: faRightFromBracket, onClick: () => void handleSignOut() }
  ];

  return (
    <DynamicsShellTemplate
      appTitle="SoftScani"
      portalLabel={`${user.role_name} · ${currentShop?.shop_name ?? 'Vendor Portal'}`}
      navItems={navItems}
      userLabel={user.full_name}
      commandBar={
        <div className="space-y-2">
          <CommandBarTemplate
            title={visibleNavItems.find((i) => i.moduleKey === activeKey)?.label ?? 'Vendor Portal'}
            subtitle={
              subscription
                ? `Plan: ${subscription.plan_name ?? '—'} · Valid: ${subscription.start_date ?? '—'} → ${subscription.end_date ?? '—'} (${subscription.is_service_allowed ? 'ACTIVE' : 'LOCKED'})`
                : undefined
            }
            actions={commandActions}
          />
          {currentShop && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-dynamics-textMuted">Active Shop Branch:</span>
              {canSwitchShops ? (
                <>
                  <select
                    className="dynamics-input w-auto py-1"
                    value={currentShop.id}
                    onChange={(e) => setSelectedShopId(e.target.value)}
                  >
                    {shops.map((s) => (
                      <option key={s.id} value={s.id}>{s.shop_code} — {s.shop_name}</option>
                    ))}
                  </select>
                  <span className="text-[11px] text-dynamics-textMuted">({shops.length} shops accessible)</span>
                </>
              ) : (
                <>
                  <span className="px-2 py-0.5 bg-dynamics-rail border border-dynamics-border rounded-dynamics font-medium text-dynamics-text">
                    {currentShop.shop_code} — {currentShop.shop_name}
                  </span>
                  {!user.is_owner && (
                    <span className="text-[11px] text-dynamics-textMuted">(Single-shop access)</span>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        {subscription && !subscription.is_service_allowed && (
          <ErrorAlertBanner
            title="Subscription Inactive / Expired"
            message="Your shop subscription is currently locked or expired. Customer uploads and printing are paused until renewed by platform Super-Admin."
          />
        )}

        {!currentShop ? (
          <ErrorAlertBanner
            title="No Shop Assigned"
            message="Your account has no active shop assigned. Contact your Vendor Owner or Super-Admin."
          />
        ) : !canView(activePermKey) ? (
          <ErrorAlertBanner
            title="Module Access Denied"
            message={`Your role (${user.role_name}) does not have permission to view ${activeKey}.`}
          />
        ) : activeKey === 'QUEUE_MONITOR' ? (
          <VendorQueueTab
            token={token}
            shopId={currentShop.id}
            shop={currentShop}
            supportedPaperSizes={currentShop.supported_paper_sizes}
            user={user}
            coa={coa}
            accountSettings={accountSettings}
            refreshTrigger={refreshCounter}
          />
        ) : activeKey === 'QUEUE_HISTORY_12H' ? (
          <VendorHistory12hTab
            token={token}
            shopId={currentShop.id}
            refreshTrigger={refreshCounter}
          />
        ) : activeKey === 'COA_MANAGEMENT' ||
          activeKey === 'ACCOUNT_MAPPING' ||
          activeKey === 'VOUCHER_ENTRY' ||
          activeKey === 'FINANCIAL_REPORTS' ? (
          <VendorFinanceTab
            mode={activeKey}
            token={token}
            shopId={currentShop.id}
            user={user}
            coa={coa}
            accountSettings={accountSettings}
            onRefreshBootstrap={onRefreshBootstrap}
            refreshTrigger={refreshCounter}
          />
        ) : (
          <VendorOpsAndRbacTab
            mode={activeKey === 'SHOP_BRANCH_SETTINGS' ? 'PRICING_SETTINGS' : activeKey}
            token={token}
            user={user}
            shop={currentShop}
            shops={shops}
            coa={coa}
            onRefreshBootstrap={onRefreshBootstrap}
            refreshTrigger={refreshCounter}
          />
        )}
      </div>
    </DynamicsShellTemplate>
  );
}
