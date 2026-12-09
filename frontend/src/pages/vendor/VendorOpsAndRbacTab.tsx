import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faArrowDown,
  faArrowUp,
  faArrowUpRightFromSquare,
  faCopy,
  faDesktop,
  faDownload,
  faFolderOpen,
  faKey,
  faPenToSquare,
  faPlus,
  faPrint,
  faRotate,
  faSave,
  faShieldHalved
} from '@fortawesome/free-solid-svg-icons';
import { DataGridColumn, DataGridTemplate } from '../../components/templates/DataGridTemplate';
import { ErrorAlertBanner } from '../../components/templates/ErrorAlertBanner';
import { ModalTemplate } from '../../components/templates/ModalTemplate';
import { apiRequest } from '../../lib/apiClient';
import { encodeCustomerQrUrl } from '../../lib/encryptedRouter';
import { supabase } from '../../lib/supabase';
import { CoaAccount, PRINT_AGENT_DOWNLOAD_LINKS, ShopPrinterRow, VendorShop, VendorUserProfile } from './types';

interface SystemModuleRow {
  module_code: string;
  module_name: string;
  category: string;
}

interface RolePermRow {
  module_code: string;
  can_view: boolean;
  can_create: boolean;
  can_edit: boolean;
  can_delete: boolean;
  can_approve: boolean;
  can_reverse: boolean;
}

interface UserPermOverrideRow {
  module_code: string;
  can_view: boolean | null;
  can_create: boolean | null;
  can_edit: boolean | null;
  can_delete: boolean | null;
  can_approve: boolean | null;
  can_reverse: boolean | null;
}

interface VendorRoleRow {
  id: string;
  role_name: string;
  description: string | null;
  is_system_default?: boolean;
  tb_vendor_role_permissions: RolePermRow[];
}

interface StaffUserRow {
  id: string;
  full_name: string;
  email: string;
  role_id: string;
  default_shop_id: string | null;
  default_cash_account_id: string | null;
  max_discount_percent: number;
  is_owner: boolean;
  is_active: boolean;
  tb_vendor_roles?: { role_name: string };
  tb_vendor_user_shop_access?: Array<{ shop_id: string }>;
  tb_vendor_user_permission_overrides?: UserPermOverrideRow[];
}

interface ShopAgentMeta {
  id: string;
  shop_code: string;
  shop_name: string;
  agent_key_prefix: string | null;
  agent_last_seen_at: string | null;
  agent_version: string | null;
  agent_machine_name: string | null;
}

interface VendorOpsAndRbacTabProps {
  mode: 'PRINTER_MANAGEMENT' | 'PRICING_SETTINGS' | 'USER_MANAGEMENT';
  token: string;
  user: VendorUserProfile;
  shop: VendorShop;
  shops: VendorShop[];
  coa: CoaAccount[];
  onRefreshBootstrap: () => Promise<void>;
  refreshTrigger: number;
}

export function VendorOpsAndRbacTab({
  mode,
  token,
  user,
  shop,
  shops,
  coa,
  onRefreshBootstrap,
  refreshTrigger
}: VendorOpsAndRbacTabProps) {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [printers, setPrinters] = useState<ShopPrinterRow[]>([]);
  const [editingPrinter, setEditingPrinter] = useState<ShopPrinterRow | null>(null);
  const [agentMeta, setAgentMeta] = useState<ShopAgentMeta | null>(null);
  const [rotatedSecret, setRotatedSecret] = useState<string | null>(null);
  const [rotatingKey, setRotatingKey] = useState(false);
  const [copiedNote, setCopiedNote] = useState<string | null>(null);

  const [modules, setModules] = useState<SystemModuleRow[]>([]);
  const [roles, setRoles] = useState<VendorRoleRow[]>([]);
  const [staffUsers, setStaffUsers] = useState<StaffUserRow[]>([]);
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<StaffUserRow | null>(null);
  const [editingUserRights, setEditingUserRights] = useState<StaffUserRow | null>(null);
  const [editingRole, setEditingRole] = useState<VendorRoleRow | null>(null);
  const [createRoleOpen, setCreateRoleOpen] = useState(false);

  const canViewUsers = user.is_owner || Boolean(user.permissions.USER_MANAGEMENT?.can_view);
  const canCreateUsers = user.is_owner || Boolean(user.permissions.USER_MANAGEMENT?.can_create);
  const canEditUsers = user.is_owner || Boolean(user.permissions.USER_MANAGEMENT?.can_edit);

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      if (mode === 'PRINTER_MANAGEMENT') {
        const res = await apiRequest<{ ok: true; printers: ShopPrinterRow[]; agentMeta?: ShopAgentMeta | null }>(
          `/api/vendor/printers?shopId=${encodeURIComponent(shop.id)}`,
          { token }
        );
        setPrinters(res.printers);
        setAgentMeta(res.agentMeta ?? null);
      } else if (mode === 'USER_MANAGEMENT') {
        if (!canViewUsers) {
          setErrorMsg('You do not have VIEW right for User Management. Ask your Vendor Owner to grant access.');
          return;
        }
        const res = await apiRequest<{ ok: true; modules: SystemModuleRow[]; roles: VendorRoleRow[]; users: StaffUserRow[] }>(
          '/api/vendor/rbac',
          { token }
        );
        setModules(res.modules);
        setRoles(res.roles);
        setStaffUsers(res.users);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load configuration.');
    } finally {
      setLoading(false);
    }
  }, [mode, shop.id, token, canViewUsers]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTrigger]);

  useEffect(() => {
    if (mode !== 'PRINTER_MANAGEMENT') return;
    const ch = supabase
      .channel(`vendor-printers-${shop.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tb_shop_printers', filter: `shop_id=eq.${shop.id}` },
        () => void loadData()
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(ch);
    };
  }, [mode, shop.id, loadData]);

  async function handleRotateAgentKey() {
    setRotatingKey(true);
    setErrorMsg(null);
    setCopiedNote(null);
    try {
      const res = await apiRequest<{ ok: true; agentMeta: ShopAgentMeta; oneTimeAgentSecret: string }>(
        `/api/vendor/shops/${encodeURIComponent(shop.id)}/rotate-agent-key`,
        { method: 'POST', token, body: {} }
      );
      setAgentMeta(res.agentMeta);
      setRotatedSecret(res.oneTimeAgentSecret);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to generate new agent key.');
    } finally {
      setRotatingKey(false);
    }
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedNote(`${label} copied`);
      window.setTimeout(() => setCopiedNote(null), 2500);
    } catch {
      setErrorMsg(`Clipboard permission blocked while copying ${label}.`);
    }
  }

  async function movePrinterPriority(printerId: string, poolIsColor: boolean, direction: -1 | 1) {
    const pool = printers.filter((p) => (p.printer_type ? p.printer_type === 'COLOR' : p.is_color) === poolIsColor);
    const index = pool.findIndex((p) => p.id === printerId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= pool.length) return;
    const copy = [...pool];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    try {
      await apiRequest('/api/vendor/printers/reorder', {
        method: 'POST',
        token,
        body: { shop_id: shop.id, ordered_printer_ids: copy.map((p) => p.id) }
      });
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reorder printers.');
    }
  }

  const printerCols: DataGridColumn<ShopPrinterRow>[] = [
    {
      key: 'pool',
      header: 'Type Pool',
      align: 'center',
      render: (r) => {
        const isColorPool = r.printer_type ? r.printer_type === 'COLOR' : r.is_color;
        return (
          <span
            className={`px-2 py-0.5 text-[11px] font-bold rounded-dynamics ${
              isColorPool ? 'bg-dynamics-blueLight text-dynamics-blueDark' : 'bg-dynamics-rail text-dynamics-text'
            }`}
          >
            {isColorPool ? 'COLOR POOL' : 'B&W POOL'}
          </span>
        );
      }
    },
    { key: 'pri', header: 'Priority', align: 'center', render: (r) => <span className="font-semibold">#{r.priority}</span> },
    { key: 'disp', header: 'Display Name', render: (r) => <span className="font-medium">{r.display_name}</span> },
    { key: 'os', header: 'Windows OS Name', render: (r) => <span className="font-mono text-xs">{r.os_printer_name}</span> },
    { key: 'caps', header: 'Capabilities', render: (r) => `${r.supports_duplex ? 'Duplex' : 'Simplex'} · ${r.supported_paper_sizes.join(', ')}` },
    { key: 'stat', header: 'Spooler Status', render: (r) => <span className={`px-2 py-0.5 text-xs font-semibold rounded-dynamics ${r.work_offline || r.spooler_status === 'OFFLINE' || r.spooler_status === 'ERROR' ? 'bg-dynamics-dangerBg text-dynamics-danger' : 'bg-dynamics-successBg text-dynamics-success'}`}>{r.work_offline ? 'OFFLINE' : r.spooler_status} ({r.jobs_in_queue} queued)</span> },
    { key: 'en', header: 'Enabled', render: (r) => (r.is_enabled ? 'Yes' : 'Disabled') },
    {
      key: 'act',
      header: 'Priority & Edit',
      align: 'right',
      render: (r) => {
        const isColorPool = r.printer_type ? r.printer_type === 'COLOR' : r.is_color;
        const pool = printers.filter((p) => (p.printer_type ? p.printer_type === 'COLOR' : p.is_color) === isColorPool);
        const idx = pool.findIndex((p) => p.id === r.id);
        return (
          <div className="inline-flex gap-1">
            <button type="button" disabled={idx <= 0} onClick={() => void movePrinterPriority(r.id, isColorPool, -1)} className="dynamics-btn-secondary py-1 px-2 text-xs"><FontAwesomeIcon icon={faArrowUp} /></button>
            <button type="button" disabled={idx < 0 || idx >= pool.length - 1} onClick={() => void movePrinterPriority(r.id, isColorPool, 1)} className="dynamics-btn-secondary py-1 px-2 text-xs"><FontAwesomeIcon icon={faArrowDown} /></button>
            <button type="button" onClick={() => setEditingPrinter(r)} className="dynamics-btn-secondary py-1 px-2 text-xs"><FontAwesomeIcon icon={faPenToSquare} /> Edit</button>
          </div>
        );
      }
    }
  ];

  const userCols: DataGridColumn<StaffUserRow>[] = [
    {
      key: 'name',
      header: 'Full Name',
      render: (r) => (
        <div className="flex items-center gap-1.5">
          <span className="font-medium">{r.full_name}</span>
          {r.is_owner && (
            <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-dynamics-blueLight text-dynamics-blueDark rounded-dynamics">
              Owner
            </span>
          )}
        </div>
      )
    },
    { key: 'email', header: 'Email', render: (r) => r.email },
    { key: 'role', header: 'Role', render: (r) => r.tb_vendor_roles?.role_name ?? '—' },
    {
      key: 'shops',
      header: 'Shop Rights',
      render: (r) => {
        if (r.is_owner) {
          return (
            <span className="text-xs font-medium text-dynamics-blue">
              All Shops ({shops.length}){shops.length > 1 ? ' · Can Switch' : ''}
            </span>
          );
        }
        const explicitIds = (r.tb_vendor_user_shop_access ?? []).map((s) => s.shop_id);
        const effectiveIds = explicitIds.length > 0 ? explicitIds : r.default_shop_id ? [r.default_shop_id] : [];
        if (effectiveIds.length === 0) {
          return <span className="text-xs text-dynamics-danger">No Shop Assigned</span>;
        }
        const labels = effectiveIds.map((id) => shops.find((s) => s.id === id)?.shop_code ?? id.slice(0, 6));
        return (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span>{labels.join(', ')}</span>
            {effectiveIds.length > 1 ? (
              <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-dynamics-successBg text-dynamics-success rounded-dynamics">
                Can Switch
              </span>
            ) : (
              <span className="text-[11px] text-dynamics-textMuted">(Single Shop)</span>
            )}
          </div>
        );
      }
    },
    { key: 'disc', header: 'Max Disc %', align: 'center', render: (r) => `${r.max_discount_percent}%` },
    {
      key: 'rights',
      header: 'User Rights',
      render: (r) => {
        if (r.is_owner) return <span className="text-xs font-medium text-dynamics-blue">Full Access</span>;
        const cnt = r.tb_vendor_user_permission_overrides?.length ?? 0;
        return cnt > 0 ? (
          <span className="px-2 py-0.5 text-[11px] font-semibold bg-dynamics-warningBg text-dynamics-warning rounded-dynamics">
            {cnt} Custom Override{cnt > 1 ? 's' : ''}
          </span>
        ) : (
          <span className="text-xs text-dynamics-textMuted">From Role</span>
        );
      }
    },
    { key: 'stat', header: 'Active', render: (r) => (r.is_active ? 'Yes' : 'Disabled') },
    {
      key: 'edit',
      header: 'Manage',
      align: 'right',
      render: (r) => (
        <div className="inline-flex gap-1">
          {!r.is_owner && canEditUsers && (
            <button
              type="button"
              onClick={() => setEditingUserRights(r)}
              className="dynamics-btn-secondary py-1 px-2 text-xs"
            >
              <FontAwesomeIcon icon={faShieldHalved} /> User Rights
            </button>
          )}
          {canEditUsers && (
            <button
              type="button"
              onClick={() => {
                setEditingUser(r);
                setUserModalOpen(true);
              }}
              className="dynamics-btn-secondary py-1 px-2 text-xs"
            >
              <FontAwesomeIcon icon={faPenToSquare} /> Edit
            </button>
          )}
        </div>
      )
    }
  ];

  return (
    <div className="space-y-5">
      <ErrorAlertBanner title="Configuration Error" message={errorMsg} onDismiss={() => setErrorMsg(null)} />

      {mode === 'PRINTER_MANAGEMENT' && (
        <>
          <div className="dynamics-card p-4 space-y-3 border-l-4 border-l-dynamics-blue">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FontAwesomeIcon icon={faDesktop} className="text-dynamics-blue" />
                <div>
                  <h2 className="text-sm font-semibold text-dynamics-text">Windows Print Agent Status &amp; Pairing</h2>
                  <p className="text-xs text-dynamics-textMuted">
                    Sign in directly inside SoftScani Print Agent with your Vendor Email &amp; Password to pair automatically — no manual secret keys needed. Color jobs route strictly to Color Pool; B&amp;W jobs strictly to B&amp;W Pool.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {copiedNote && <span className="text-xs font-medium text-dynamics-success">{copiedNote}</span>}
                <button
                  type="button"
                  disabled={rotatingKey}
                  onClick={() => void handleRotateAgentKey()}
                  className="dynamics-btn-primary text-xs"
                >
                  <FontAwesomeIcon icon={faRotate} spin={rotatingKey} />
                  <span>{agentMeta?.agent_key_prefix ? 'Rotate Agent Key' : 'Generate Agent Key'}</span>
                </button>
              </div>
            </div>

            {user.is_owner && (
              <div className="p-3 bg-dynamics-blueLight/20 border border-dynamics-blue/30 rounded-dynamics flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-semibold text-dynamics-text flex items-center gap-1.5">
                    <FontAwesomeIcon icon={faDownload} className="text-dynamics-blue" />
                    <span>SoftScani Windows Print Agent Installer (Owner Only)</span>
                  </div>
                  <p className="text-[11px] text-dynamics-textMuted mt-0.5">
                    Zero-dependency single-file Windows installer for counter PCs. Install once and sign in with your Vendor account.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={PRINT_AGENT_DOWNLOAD_LINKS.directDownloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="dynamics-btn-primary text-xs"
                  >
                    <FontAwesomeIcon icon={faDownload} />
                    <span>Download Installer (.exe)</span>
                  </a>
                  <a
                    href={PRINT_AGENT_DOWNLOAD_LINKS.fileViewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="dynamics-btn-secondary text-xs"
                  >
                    <FontAwesomeIcon icon={faArrowUpRightFromSquare} />
                    <span>Drive File</span>
                  </a>
                  <a
                    href={PRINT_AGENT_DOWNLOAD_LINKS.folderUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="dynamics-btn-secondary text-xs"
                  >
                    <FontAwesomeIcon icon={faFolderOpen} />
                    <span>Open Folder</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => void copyText(PRINT_AGENT_DOWNLOAD_LINKS.fileViewUrl, 'Installer Link')}
                    className="dynamics-btn-secondary text-xs"
                  >
                    <FontAwesomeIcon icon={faCopy} />
                    <span>Copy Link</span>
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
              <div className="p-2.5 bg-dynamics-rail rounded-dynamics">
                <div className="text-dynamics-textMuted uppercase tracking-wide text-[10px] font-semibold">Shop ID (Copy into Agent)</div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="font-mono truncate">{shop.id}</span>
                  <button
                    type="button"
                    onClick={() => void copyText(shop.id, 'Shop ID')}
                    className="dynamics-btn-secondary py-0.5 px-2 text-[11px] shrink-0"
                  >
                    <FontAwesomeIcon icon={faCopy} /> Copy
                  </button>
                </div>
              </div>
              <div className="p-2.5 bg-dynamics-rail rounded-dynamics">
                <div className="text-dynamics-textMuted uppercase tracking-wide text-[10px] font-semibold">Current Key Prefix</div>
                <div className="mt-1 font-mono font-medium">
                  {agentMeta?.agent_key_prefix ? `${agentMeta.agent_key_prefix}...` : 'Not provisioned'}
                </div>
              </div>
              <div className="p-2.5 bg-dynamics-rail rounded-dynamics">
                <div className="text-dynamics-textMuted uppercase tracking-wide text-[10px] font-semibold">Agent Heartbeat</div>
                <div className="mt-1">
                  {agentMeta?.agent_last_seen_at ? (
                    <span className="font-medium text-dynamics-text">
                      {agentMeta.agent_machine_name || 'Shop PC'} ({agentMeta.agent_version || 'v1'}) ·{' '}
                      {new Date(agentMeta.agent_last_seen_at).toLocaleString()}
                    </span>
                  ) : (
                    <span className="text-dynamics-textMuted">Waiting for first agent connection</span>
                  )}
                </div>
              </div>
            </div>

            {rotatedSecret && (
              <div className="p-3 bg-dynamics-successBg border border-dynamics-success/30 rounded-dynamics space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-dynamics-success flex items-center gap-1.5">
                    <FontAwesomeIcon icon={faKey} /> New Agent Secret Issued (Save now — shown once)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => void copyText(rotatedSecret, 'Agent Secret')}
                      className="dynamics-btn-secondary py-1 px-2 text-[11px]"
                    >
                      <FontAwesomeIcon icon={faCopy} /> Copy Secret
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(
                          JSON.stringify(
                            {
                              apiBaseUrl: (import.meta.env.VITE_BACKEND_URL || 'http://localhost:4000').replace(/\/$/, ''),
                              shopId: shop.id,
                              agentSecret: rotatedSecret,
                              payloadEncKey: import.meta.env.VITE_PAYLOAD_ENC_KEY || ''
                            },
                            null,
                            2
                          ),
                          'Pairing Bundle JSON'
                        )
                      }
                      className="dynamics-btn-primary py-1 px-2.5 text-[11px]"
                    >
                      <FontAwesomeIcon icon={faCopy} /> Copy 1-Click Pairing Bundle
                    </button>
                  </div>
                </div>
                <div className="font-mono text-[11px] bg-dynamics-surface p-2 rounded-dynamics border border-dynamics-border select-all break-all">
                  {rotatedSecret}
                </div>
              </div>
            )}
          </div>

          <p className="text-xs text-dynamics-textMuted">
            Windows Print Agent discovers USB/Network printers automatically. Order priorities (#1 = primary) and capabilities for automatic failover.
          </p>
          <DataGridTemplate
            columns={printerCols}
            rows={printers}
            rowKey={(r) => r.id}
            loading={loading}
            emptyMessage="No printers synced from Windows Agent yet."
            searchableText={(r) => `${r.display_name} ${r.os_printer_name} ${r.spooler_status}`}
            searchPlaceholder="Search printer..."
          />
          <EditPrinterModal
            printer={editingPrinter}
            token={token}
            onClose={() => setEditingPrinter(null)}
            onSuccess={async () => {
              setEditingPrinter(null);
              await loadData();
            }}
          />
        </>
      )}

      {mode === 'PRICING_SETTINGS' && (
        <PricingAndQrPanel shop={shop} token={token} onSaved={onRefreshBootstrap} />
      )}

      {mode === 'USER_MANAGEMENT' && canViewUsers && (
        <div className="space-y-6">
          <div className="space-y-2">
            <div className="flex justify-between items-center">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-dynamics-textMuted">Vendor Portal Users</h2>
              {canCreateUsers && (
                <button type="button" onClick={() => { setEditingUser(null); setUserModalOpen(true); }} className="dynamics-btn-primary text-xs">
                  <FontAwesomeIcon icon={faPlus} /> Add Staff User
                </button>
              )}
            </div>
            <DataGridTemplate
              columns={userCols}
              rows={staffUsers}
              rowKey={(r) => r.id}
              loading={loading}
              searchableText={(r) => `${r.full_name} ${r.email} ${r.tb_vendor_roles?.role_name ?? ''}`}
              searchPlaceholder="Search staff user or role..."
            />
          </div>

          <div className="space-y-2">
            <div className="flex justify-between items-center">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-dynamics-textMuted">Roles &amp; Module Rights</h2>
              {canCreateUsers && (
                <button type="button" onClick={() => setCreateRoleOpen(true)} className="dynamics-btn-secondary text-xs">
                  <FontAwesomeIcon icon={faPlus} /> Create Custom Role
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {roles.map((role) => (
                <div key={role.id} className="dynamics-card p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-sm">{role.role_name}</span>
                    {canEditUsers && (
                      <button type="button" onClick={() => setEditingRole(role)} className="dynamics-btn-secondary py-1 px-2 text-xs">
                        <FontAwesomeIcon icon={faShieldHalved} /> Rights
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-dynamics-textMuted">{role.description ?? 'Custom role'}</p>
                </div>
              ))}
            </div>
          </div>

          <StaffUserModal
            open={userModalOpen}
            staffUser={editingUser}
            roles={roles}
            shops={shops}
            coa={coa}
            token={token}
            onClose={() => setUserModalOpen(false)}
            onSuccess={async () => {
              setUserModalOpen(false);
              await loadData();
              await onRefreshBootstrap();
            }}
          />

          <RolePermissionsModal
            role={editingRole}
            modules={modules}
            token={token}
            onClose={() => setEditingRole(null)}
            onSuccess={async () => {
              setEditingRole(null);
              await loadData();
              await onRefreshBootstrap();
            }}
          />

          <UserPermissionsModal
            staffUser={editingUserRights}
            roles={roles}
            modules={modules}
            token={token}
            onClose={() => setEditingUserRights(null)}
            onSuccess={async () => {
              setEditingUserRights(null);
              await loadData();
              await onRefreshBootstrap();
            }}
          />

          <CreateRoleModal
            open={createRoleOpen}
            modules={modules}
            token={token}
            onClose={() => setCreateRoleOpen(false)}
            onSuccess={async () => {
              setCreateRoleOpen(false);
              await loadData();
            }}
          />
        </div>
      )}
    </div>
  );
}

function PricingAndQrPanel({ shop, token, onSaved }: { shop: VendorShop; token: string; onSaved: () => Promise<void> }) {
  const [bwRate, setBwRate] = useState(String(shop.per_page_bw));
  const [colorRate, setColorRate] = useState(String(shop.per_page_color));
  const [bwDuplexRate, setBwDuplexRate] = useState(
    shop.per_page_bw_duplex !== null && shop.per_page_bw_duplex !== undefined ? String(shop.per_page_bw_duplex) : ''
  );
  const [colorDuplexRate, setColorDuplexRate] = useState(
    shop.per_page_color_duplex !== null && shop.per_page_color_duplex !== undefined ? String(shop.per_page_color_duplex) : ''
  );
  const [duplexDisc, setDuplexDisc] = useState(String(shop.duplex_discount_percent));
  const [legalSur, setLegalSur] = useState(String(shop.legal_surcharge_per_page));
  const [photoRate, setPhotoRate] = useState(String(shop.photo_paper_per_page));
  const [defaultDlFormat, setDefaultDlFormat] = useState<'ORIGINAL' | 'PDF' | 'DOCX' | 'PPTX'>(
    shop.default_download_format ?? 'ORIGINAL'
  );
  const [jobIdMode, setJobIdMode] = useState(shop.job_id_mode);
  const [rushHourMode, setRushHourMode] = useState(Boolean(shop.rush_hour_mode_enabled));
  const [allowName, setAllowName] = useState(shop.allow_customer_name_optional);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const encryptedQrUrl = encodeCustomerQrUrl(shop.shop_code);

  useEffect(() => {
    setBwRate(String(shop.per_page_bw));
    setColorRate(String(shop.per_page_color));
    setBwDuplexRate(
      shop.per_page_bw_duplex !== null && shop.per_page_bw_duplex !== undefined ? String(shop.per_page_bw_duplex) : ''
    );
    setColorDuplexRate(
      shop.per_page_color_duplex !== null && shop.per_page_color_duplex !== undefined ? String(shop.per_page_color_duplex) : ''
    );
    setDuplexDisc(String(shop.duplex_discount_percent));
    setLegalSur(String(shop.legal_surcharge_per_page));
    setPhotoRate(String(shop.photo_paper_per_page));
    setDefaultDlFormat(shop.default_download_format ?? 'ORIGINAL');
    setJobIdMode(shop.job_id_mode);
    setRushHourMode(Boolean(shop.rush_hour_mode_enabled));
    setAllowName(shop.allow_customer_name_optional);

    QRCode.toDataURL(encryptedQrUrl, { width: 1024, margin: 1, errorCorrectionLevel: 'M' })
      .then(setQrDataUrl)
      .catch((e) => setErr(e instanceof Error ? e.message : 'QR generation failed.'));
  }, [shop, encryptedQrUrl]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setOkMsg(null);
    setSaving(true);
    try {
      await apiRequest(`/api/vendor/shops/${shop.id}/settings`, {
        method: 'PATCH',
        token,
        body: {
          per_page_bw: Number(bwRate),
          per_page_color: Number(colorRate),
          per_page_bw_duplex: bwDuplexRate.trim() === '' ? null : Number(bwDuplexRate),
          per_page_color_duplex: colorDuplexRate.trim() === '' ? null : Number(colorDuplexRate),
          duplex_discount_percent: Number(duplexDisc),
          legal_surcharge_per_page: Number(legalSur),
          photo_paper_per_page: Number(photoRate),
          default_download_format: defaultDlFormat,
          job_id_mode: jobIdMode,
          rush_hour_mode_enabled: rushHourMode,
          allow_customer_name_optional: allowName
        }
      });
      await onSaved();
      setOkMsg('Pricing & Rush-Hour Windows Agent settings updated (version bumped).');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save shop settings.');
    } finally {
      setSaving(false);
    }
  }

  function handlePrintPoster() {
    const win = window.open('', '_blank', 'width=840,height=1050');
    if (!win) {
      setErr('Popup blocked! Allow popups to print the counter QR poster.');
      return;
    }
    win.document.write(`
      <!doctype html>
      <html>
      <head>
        <title>${shop.shop_name} — SoftScani QR Poster</title>
        <style>
          @page { size: A4 portrait; margin: 10mm; }
          * { box-sizing: border-box; }
          html, body {
            margin: 0;
            padding: 0;
            width: 100%;
            height: 100%;
            font-family: "Segoe UI", Arial, sans-serif;
            color: #1F2328;
            background: #FFFFFF;
          }
          .poster {
            width: 100%;
            height: 96vh;
            border: 4px solid #0078D4;
            border-radius: 10px;
            padding: 16px 20px;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: space-between;
            text-align: center;
          }
          .top-brand {
            width: 100%;
            border-bottom: 2px solid #EDEBE9;
            padding-bottom: 10px;
          }
          .softscani-tag {
            font-size: 13px;
            font-weight: 700;
            color: #0078D4;
            letter-spacing: 0.4px;
            text-transform: uppercase;
            margin-bottom: 4px;
          }
          h1 {
            margin: 0;
            font-size: 38px;
            line-height: 1.1;
            color: #005A9E;
            font-weight: 800;
          }
          .sub {
            margin: 6px 0 0;
            font-size: 16px;
            color: #59636E;
            font-weight: 600;
          }
          .qr-wrap {
            flex: 1;
            width: 100%;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 8px 0;
            min-height: 0;
          }
          .qr-img {
            width: min(86vw, 175mm);
            height: min(86vw, 175mm);
            max-width: 100%;
            max-height: 100%;
            object-fit: contain;
            display: block;
          }
          .footer {
            width: 100%;
            border-top: 2px solid #EDEBE9;
            padding-top: 10px;
          }
          .rates {
            font-size: 17px;
            font-weight: 700;
            color: #1F2328;
            margin-bottom: 4px;
          }
          .credit {
            font-size: 12px;
            color: #59636E;
            font-weight: 600;
          }
        </style>
      </head>
      <body>
        <div class="poster">
          <div class="top-brand">
            <div class="softscani-tag">SoftScani</div>
            <h1>${shop.shop_name}</h1>
            <p class="sub">Scan QR with Phone Camera to Upload &amp; Print Instantly</p>
          </div>
          <div class="qr-wrap">
            <img src="${qrDataUrl}" alt="Shop QR Code" class="qr-img" />
          </div>
          <div class="footer">
            <div class="rates">B&amp;W: Rs. ${bwRate}/page &nbsp;|&nbsp; Color: Rs. ${colorRate}/page</div>
            <div class="credit">Zero-Retention Contactless Printing · SoftScani</div>
          </div>
        </div>
        <script>window.onload=function(){window.print();};</script>
      </body>
      </html>
    `);
    win.document.close();
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      <form onSubmit={handleSave} className="dynamics-card p-5 lg:col-span-2 space-y-4">
        <h2 className="text-sm font-semibold">Shop Rate Card &amp; Print Configuration ({shop.shop_code})</h2>
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        {okMsg && <div className="p-2.5 bg-dynamics-successBg text-dynamics-success text-xs rounded-dynamics">{okMsg}</div>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className="text-xs font-semibold">B&amp;W Single-Side / Page (Rs.)</label><input required type="number" step="0.01" className="dynamics-input" value={bwRate} onChange={(e) => setBwRate(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Color Single-Side / Page (Rs.)</label><input required type="number" step="0.01" className="dynamics-input" value={colorRate} onChange={(e) => setColorRate(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">B&amp;W Duplex / Page (Optional)</label><input type="number" step="0.01" min="0" placeholder="Uses Duplex Discount % if blank" className="dynamics-input" value={bwDuplexRate} onChange={(e) => setBwDuplexRate(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Color Duplex / Page (Optional)</label><input type="number" step="0.01" min="0" placeholder="Uses Duplex Discount % if blank" className="dynamics-input" value={colorDuplexRate} onChange={(e) => setColorDuplexRate(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Duplex Discount (%)</label><input required type="number" step="0.01" className="dynamics-input" value={duplexDisc} onChange={(e) => setDuplexDisc(e.target.value)} /></div>
          <div>
            <label className="text-xs font-semibold">Default Download Format (Edit Hold)</label>
            <select className="dynamics-input" value={defaultDlFormat} onChange={(e) => setDefaultDlFormat(e.target.value as 'ORIGINAL' | 'PDF' | 'DOCX' | 'PPTX')}>
              <option value="ORIGINAL">Original Uploaded Format (Default)</option>
              <option value="PDF">PDF</option>
              <option value="DOCX">Word (.docx)</option>
              <option value="PPTX">Slides (.pptx)</option>
            </select>
          </div>
          <div><label className="text-xs font-semibold">Legal Paper Surcharge / Page (Rs.)</label><input required type="number" step="0.01" className="dynamics-input" value={legalSur} onChange={(e) => setLegalSur(e.target.value)} /></div>
          <div><label className="text-xs font-semibold">Photo Paper Rate / Page (Rs.)</label><input required type="number" step="0.01" className="dynamics-input" value={photoRate} onChange={(e) => setPhotoRate(e.target.value)} /></div>
          <div>
            <label className="text-xs font-semibold">Job Identification Mode</label>
            <select className="dynamics-input" value={jobIdMode} onChange={(e) => setJobIdMode(e.target.value as VendorShop['job_id_mode'])}>
              <option value="SCREEN_ONLY">Screen Matching Only (0 Extra Paper)</option>
              <option value="HEADER_STAMP">Top Margin Header Stamp on Page 1 (0 Extra Paper)</option>
              <option value="FOOTER_TASK_END">Rush-Hour Bottom Footer End-of-Task Marker (0 Extra Paper)</option>
              <option value="BANNER_SLIP">Full Rush-Hour Banner Separator Slip (1 Extra Page/Job)</option>
            </select>
          </div>
        </div>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={rushHourMode} onChange={(e) => {
            setRushHourMode(e.target.checked);
            if (e.target.checked && jobIdMode === 'SCREEN_ONLY') setJobIdMode('FOOTER_TASK_END');
          }} />
          Enable Rush-Hour Mode (Automatically stamps designated Task # at the bottom of each job&apos;s final page)
        </label>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={allowName} onChange={(e) => setAllowName(e.target.checked)} />
          Prompt customer for optional Name on upload (displays as Name - Code)
        </label>
        <button type="submit" disabled={saving} className="dynamics-btn-primary">
          <FontAwesomeIcon icon={faSave} /> {saving ? 'Saving...' : 'Save Settings'}
        </button>
      </form>

      <div className="dynamics-card p-5 flex flex-col items-center text-center space-y-3">
        <h2 className="text-sm font-semibold">Encrypted Counter QR Code</h2>
        <p className="text-xs text-dynamics-textMuted">
          Customers scan this encrypted QR URL. Shop code and IDs remain hidden from the public URL.
        </p>
        {qrDataUrl && <img src={qrDataUrl} alt="Shop Encrypted QR" className="w-52 h-52 border border-dynamics-border p-2 bg-white rounded-dynamics" />}
        <button type="button" onClick={handlePrintPoster} className="dynamics-btn-primary w-full justify-center">
          <FontAwesomeIcon icon={faPrint} /> Print Counter QR Poster
        </button>
      </div>
    </div>
  );
}

function EditPrinterModal({
  printer,
  token,
  onClose,
  onSuccess
}: {
  printer: ShopPrinterRow | null;
  token: string;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}) {
  const [displayName, setDisplayName] = useState('');
  const [isColor, setIsColor] = useState(false);
  const [supportsDuplex, setSupportsDuplex] = useState(false);
  const [isEnabled, setIsEnabled] = useState(true);
  const [maxQueue, setMaxQueue] = useState('5');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (printer) {
      setDisplayName(printer.display_name);
      setIsColor(printer.is_color);
      setSupportsDuplex(printer.supports_duplex);
      setIsEnabled(printer.is_enabled);
      setMaxQueue(String(printer.max_queue_threshold));
    }
  }, [printer]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!printer) return;
    setErr(null);
    setSaving(true);
    try {
      await apiRequest(`/api/vendor/printers/${printer.id}`, {
        method: 'PATCH',
        token,
        body: {
          display_name: displayName,
          is_color: isColor,
          supports_duplex: supportsDuplex,
          is_enabled: isEnabled,
          max_queue_threshold: Number(maxQueue)
        }
      });
      await onSuccess();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to update printer.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalTemplate open={Boolean(printer)} title={`Configure Printer: ${printer?.os_printer_name ?? ''}`} onClose={onClose} maxWidthClass="max-w-md">
      <form onSubmit={handleSubmit} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <div><label className="text-xs font-semibold">Display Name</label><input required className="dynamics-input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} /></div>
        <div><label className="text-xs font-semibold">Failover Queue Threshold</label><input required type="number" min={1} className="dynamics-input" value={maxQueue} onChange={(e) => setMaxQueue(e.target.value)} /></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isColor} onChange={(e) => setIsColor(e.target.checked)} /> Color Printer</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={supportsDuplex} onChange={(e) => setSupportsDuplex(e.target.checked)} /> Supports Duplex (Double-Sided)</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isEnabled} onChange={(e) => setIsEnabled(e.target.checked)} /> Printer Enabled</label>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Saving...' : 'Save Printer'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}

function StaffUserModal({
  open,
  staffUser,
  roles,
  shops,
  coa,
  token,
  onClose,
  onSuccess
}: {
  open: boolean;
  staffUser: StaffUserRow | null;
  roles: VendorRoleRow[];
  shops: VendorShop[];
  coa: CoaAccount[];
  token: string;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}) {
  const cashAccounts = coa.filter((c) => c.account_category === 'CASH' || c.account_category === 'BANK_WALLET');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [roleId, setRoleId] = useState('');
  const [defaultShopId, setDefaultShopId] = useState('');
  const [defaultCashId, setDefaultCashId] = useState('');
  const [maxDisc, setMaxDisc] = useState('100');
  const [selectedShopIds, setSelectedShopIds] = useState<string[]>([]);
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setErr(null);
    setFullName(staffUser?.full_name ?? '');
    setEmail(staffUser?.email ?? '');
    setPassword('');
    setRoleId(staffUser?.role_id ?? roles[0]?.id ?? '');
    const explicitShopIds = (staffUser?.tb_vendor_user_shop_access ?? []).map((s) => s.shop_id);
    const initialDefaultShop = staffUser?.default_shop_id ?? explicitShopIds[0] ?? shops[0]?.id ?? '';
    const initialAllowedShops = staffUser?.is_owner
      ? shops.map((s) => s.id)
      : explicitShopIds.length > 0
        ? explicitShopIds
        : initialDefaultShop
          ? [initialDefaultShop]
          : [];
    setDefaultShopId(initialDefaultShop);
    setSelectedShopIds(initialAllowedShops);
    setDefaultCashId(staffUser?.default_cash_account_id ?? cashAccounts[0]?.id ?? '');
    setMaxDisc(staffUser ? String(staffUser.max_discount_percent) : '10');
    setIsActive(staffUser ? staffUser.is_active : true);
  }, [staffUser, roles, shops, open]);

  function toggleShopAccess(shopId: string) {
    setSelectedShopIds((prev) => {
      const next = prev.includes(shopId) ? prev.filter((id) => id !== shopId) : [...prev, shopId];
      if (next.length > 0 && !next.includes(defaultShopId)) {
        setDefaultShopId(next[0]);
      } else if (next.length === 0) {
        setDefaultShopId('');
      }
      return next;
    });
  }

  function handleSelectAllShops() {
    const allIds = shops.map((s) => s.id);
    setSelectedShopIds(allIds);
    if (!defaultShopId || !allIds.includes(defaultShopId)) {
      setDefaultShopId(allIds[0] ?? '');
    }
  }

  function handleDefaultShopOnly() {
    const first = defaultShopId && shops.some((s) => s.id === defaultShopId) ? defaultShopId : shops[0]?.id ?? '';
    if (!first) return;
    setDefaultShopId(first);
    setSelectedShopIds([first]);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!staffUser?.is_owner && shops.length > 0 && selectedShopIds.length === 0) {
      setErr('Select at least one Allowed Shop Branch for this user.');
      return;
    }
    setSaving(true);
    try {
      if (staffUser) {
        await apiRequest(`/api/vendor/users/${staffUser.id}`, {
          method: 'PATCH',
          token,
          body: {
            full_name: fullName,
            role_id: roleId,
            default_shop_id: defaultShopId || null,
            default_cash_account_id: defaultCashId || null,
            max_discount_percent: Number(maxDisc),
            is_active: isActive,
            ...(staffUser.is_owner ? {} : { shop_ids: selectedShopIds })
          }
        });
      } else {
        await apiRequest('/api/vendor/users', {
          method: 'POST',
          token,
          body: {
            full_name: fullName,
            email,
            password,
            role_id: roleId,
            default_shop_id: defaultShopId || null,
            default_cash_account_id: defaultCashId || null,
            max_discount_percent: Number(maxDisc),
            shop_ids: selectedShopIds
          }
        });
      }
      await onSuccess();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save staff user.');
    } finally {
      setSaving(false);
    }
  }

  const defaultShopOptions =
    staffUser?.is_owner || selectedShopIds.length === 0
      ? shops
      : shops.filter((s) => selectedShopIds.includes(s.id));

  return (
    <ModalTemplate open={open} title={staffUser ? `Edit User: ${staffUser.full_name}` : 'Create Vendor Staff User'} onClose={onClose} maxWidthClass="max-w-lg">
      <form onSubmit={handleSubmit} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <div className="grid grid-cols-2 gap-3">
          <div><label className="text-xs font-semibold">Full Name</label><input required className="dynamics-input" value={fullName} onChange={(e) => setFullName(e.target.value)} /></div>
          {!staffUser && (
            <>
              <div><label className="text-xs font-semibold">Email</label><input required type="email" className="dynamics-input" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
              <div><label className="text-xs font-semibold">Password (min 8)</label><input required type="password" minLength={8} className="dynamics-input" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
            </>
          )}
          <div>
            <label className="text-xs font-semibold">Role</label>
            <select className="dynamics-input" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.role_name}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs font-semibold">Default Shop</label>
            <select
              className="dynamics-input"
              value={defaultShopId}
              onChange={(e) => {
                const sid = e.target.value;
                setDefaultShopId(sid);
                if (sid && !staffUser?.is_owner && !selectedShopIds.includes(sid)) {
                  setSelectedShopIds((prev) => [...prev, sid]);
                }
              }}
            >
              {defaultShopOptions.map((s) => <option key={s.id} value={s.id}>{s.shop_code} — {s.shop_name}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs font-semibold">Default Cashier Drawer Account</label>
            <select className="dynamics-input" value={defaultCashId} onChange={(e) => setDefaultCashId(e.target.value)}>
              {cashAccounts.map((a) => <option key={a.id} value={a.id}>{a.account_code} — {a.account_name}</option>)}
            </select>
          </div>
          <div><label className="text-xs font-semibold">Max Discount %</label><input required type="number" min={0} max={100} className="dynamics-input" value={maxDisc} onChange={(e) => setMaxDisc(e.target.value)} /></div>
        </div>
        {shops.length > 0 && (
          <div className="p-2.5 bg-dynamics-rail rounded-dynamics space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-dynamics-text">Shop Branch Rights</div>
              {!staffUser?.is_owner && shops.length > 1 && (
                <div className="flex gap-1.5">
                  <button type="button" onClick={handleSelectAllShops} className="dynamics-btn-secondary py-0.5 px-2 text-[11px]">
                    Grant All Shops
                  </button>
                  <button type="button" onClick={handleDefaultShopOnly} className="dynamics-btn-secondary py-0.5 px-2 text-[11px]">
                    Single Shop Only
                  </button>
                </div>
              )}
            </div>
            {staffUser?.is_owner ? (
              <p className="text-xs text-dynamics-textMuted">
                Primary Owner automatically has access and branch switching rights across all active shops.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap gap-3 text-xs">
                  {shops.map((s) => (
                    <label key={s.id} className="inline-flex items-center gap-1.5">
                      <input type="checkbox" checked={selectedShopIds.includes(s.id)} onChange={() => toggleShopAccess(s.id)} />
                      <span>{s.shop_code} — {s.shop_name}</span>
                    </label>
                  ))}
                </div>
                <p className="text-[11px] text-dynamics-textMuted">
                  {selectedShopIds.length === 0
                    ? 'Select at least 1 shop branch above.'
                    : selectedShopIds.length === 1
                      ? 'Single shop assigned: this user cannot switch among shops.'
                      : `Multi-shop rights (${selectedShopIds.length} branches): this user can switch among these shops in Active Shop Branch.`}
                </p>
              </>
            )}
          </div>
        )}
        {staffUser && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> User Active</label>}
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Saving...' : 'Save User'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}

function RolePermissionsModal({
  role,
  modules,
  token,
  onClose,
  onSuccess
}: {
  role: VendorRoleRow | null;
  modules: SystemModuleRow[];
  token: string;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}) {
  const [matrix, setMatrix] = useState<RolePermRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!role) return;
    const existingMap = new Map((role.tb_vendor_role_permissions ?? []).map((p) => [p.module_code, p]));
    setMatrix(
      modules.map((m) => {
        const p = existingMap.get(m.module_code);
        return {
          module_code: m.module_code,
          can_view: p?.can_view ?? false,
          can_create: p?.can_create ?? false,
          can_edit: p?.can_edit ?? false,
          can_delete: p?.can_delete ?? false,
          can_approve: p?.can_approve ?? false,
          can_reverse: p?.can_reverse ?? false
        };
      })
    );
  }, [role, modules]);

  function toggle(idx: number, field: keyof Omit<RolePermRow, 'module_code'>) {
    setMatrix((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const nextVal = !row[field];
        const updated = { ...row, [field]: nextVal };
        if (field !== 'can_view' && nextVal) {
          updated.can_view = true;
        }
        return updated;
      })
    );
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!role) return;
    setErr(null);
    setSaving(true);
    try {
      await apiRequest(`/api/vendor/roles/${role.id}/permissions`, {
        method: 'PUT',
        token,
        body: { permissions: matrix }
      });
      await onSuccess();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save role rights.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalTemplate open={Boolean(role)} title={`Module Rights: ${role?.role_name ?? ''}`} onClose={onClose} maxWidthClass="max-w-3xl">
      <form onSubmit={handleSave} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <div className="overflow-x-auto border border-dynamics-border rounded-dynamics">
          <table className="w-full text-xs">
            <thead className="bg-dynamics-rail border-b border-dynamics-border">
              <tr>
                <th className="p-2 text-left">Module</th>
                <th className="p-2">View</th>
                <th className="p-2">Create</th>
                <th className="p-2">Edit</th>
                <th className="p-2">Delete</th>
                <th className="p-2">Approve</th>
                <th className="p-2">Reverse</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-dynamics-border">
              {matrix.map((row, idx) => (
                <tr key={row.module_code}>
                  <td className="p-2 font-medium">{modules.find((m) => m.module_code === row.module_code)?.module_name ?? row.module_code}</td>
                  {(['can_view', 'can_create', 'can_edit', 'can_delete', 'can_approve', 'can_reverse'] as const).map((field) => (
                    <td key={field} className="p-2 text-center">
                      <input type="checkbox" checked={row[field]} onChange={() => toggle(idx, field)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Saving...' : 'Save Module Rights'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}

function UserPermissionsModal({
  staffUser,
  roles,
  modules,
  token,
  onClose,
  onSuccess
}: {
  staffUser: StaffUserRow | null;
  roles: VendorRoleRow[];
  modules: SystemModuleRow[];
  token: string;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}) {
  const [overrides, setOverrides] = useState<UserPermOverrideRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const baseRole = roles.find((r) => r.id === staffUser?.role_id);
  const baseRoleMap = new Map((baseRole?.tb_vendor_role_permissions ?? []).map((p) => [p.module_code, p]));

  useEffect(() => {
    if (!staffUser) return;
    const existing = new Map((staffUser.tb_vendor_user_permission_overrides ?? []).map((o) => [o.module_code, o]));
    setOverrides(
      modules.map((m) => {
        const o = existing.get(m.module_code);
        return {
          module_code: m.module_code,
          can_view: o?.can_view ?? null,
          can_create: o?.can_create ?? null,
          can_edit: o?.can_edit ?? null,
          can_delete: o?.can_delete ?? null,
          can_approve: o?.can_approve ?? null,
          can_reverse: o?.can_reverse ?? null
        };
      })
    );
  }, [staffUser, modules]);

  function setOverrideValue(idx: number, field: keyof Omit<UserPermOverrideRow, 'module_code'>, val: string) {
    const parsed = val === 'INHERIT' ? null : val === 'ALLOW';
    setOverrides((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const next = { ...row, [field]: parsed };
        if (field !== 'can_view' && parsed === true) {
          next.can_view = true;
        }
        return next;
      })
    );
  }

  function resetAllToRole() {
    setOverrides((prev) =>
      prev.map((row) => ({
        ...row,
        can_view: null,
        can_create: null,
        can_edit: null,
        can_delete: null,
        can_approve: null,
        can_reverse: null
      }))
    );
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!staffUser) return;
    setErr(null);
    setSaving(true);
    try {
      await apiRequest(`/api/vendor/users/${staffUser.id}/permissions`, {
        method: 'PUT',
        token,
        body: { overrides }
      });
      await onSuccess();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save user rights.');
    } finally {
      setSaving(false);
    }
  }

  const fields = ['can_view', 'can_create', 'can_edit', 'can_delete', 'can_approve', 'can_reverse'] as const;

  return (
    <ModalTemplate
      open={Boolean(staffUser)}
      title={`Per-User Rights Override: ${staffUser?.full_name ?? ''}`}
      subtitle={`Base Role: ${baseRole?.role_name ?? 'Staff'} — Choose Allow/Deny to override Role defaults for this user only.`}
      onClose={onClose}
      maxWidthClass="max-w-4xl"
    >
      <form onSubmit={handleSave} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <div className="flex justify-end">
          <button type="button" onClick={resetAllToRole} className="dynamics-btn-secondary py-1 px-2.5 text-xs">
            Reset All to Inherit From Role
          </button>
        </div>
        <div className="overflow-x-auto border border-dynamics-border rounded-dynamics">
          <table className="w-full text-xs">
            <thead className="bg-dynamics-rail border-b border-dynamics-border">
              <tr>
                <th className="p-2 text-left">Module</th>
                <th className="p-2">View</th>
                <th className="p-2">Create</th>
                <th className="p-2">Edit</th>
                <th className="p-2">Delete</th>
                <th className="p-2">Approve</th>
                <th className="p-2">Reverse</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-dynamics-border">
              {overrides.map((row, idx) => {
                const roleDefault = baseRoleMap.get(row.module_code);
                return (
                  <tr key={row.module_code}>
                    <td className="p-2 font-medium whitespace-nowrap">
                      {modules.find((m) => m.module_code === row.module_code)?.module_name ?? row.module_code}
                    </td>
                    {fields.map((field) => {
                      const val = row[field];
                      const selectVal = val === null ? 'INHERIT' : val ? 'ALLOW' : 'DENY';
                      const roleFlag = roleDefault?.[field] ? 'Yes' : 'No';
                      return (
                        <td key={field} className="p-1.5 text-center">
                          <select
                            value={selectVal}
                            onChange={(e) => setOverrideValue(idx, field, e.target.value)}
                            className={`dynamics-input py-1 px-1.5 text-[11px] ${
                              val === true
                                ? 'border-dynamics-success text-dynamics-success font-semibold'
                                : val === false
                                ? 'border-dynamics-danger text-dynamics-danger font-semibold'
                                : 'text-dynamics-textMuted'
                            }`}
                          >
                            <option value="INHERIT">Role ({roleFlag})</option>
                            <option value="ALLOW">Allow</option>
                            <option value="DENY">Deny</option>
                          </select>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Saving...' : 'Save User Rights'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}

function CreateRoleModal({
  open,
  modules,
  token,
  onClose,
  onSuccess
}: {
  open: boolean;
  modules: SystemModuleRow[];
  token: string;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}) {
  const [roleName, setRoleName] = useState('');
  const [description, setDescription] = useState('');
  const [matrix, setMatrix] = useState<RolePermRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRoleName('');
    setDescription('');
    setMatrix(
      modules.map((m) => ({
        module_code: m.module_code,
        can_view: m.module_code === 'QUEUE_MONITOR',
        can_create: false,
        can_edit: false,
        can_delete: false,
        can_approve: false,
        can_reverse: false
      }))
    );
  }, [open, modules]);

  function toggle(idx: number, field: keyof Omit<RolePermRow, 'module_code'>) {
    setMatrix((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const nextVal = !row[field];
        const updated = { ...row, [field]: nextVal };
        if (field !== 'can_view' && nextVal) updated.can_view = true;
        return updated;
      })
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setSaving(true);
    try {
      await apiRequest('/api/vendor/roles', {
        method: 'POST',
        token,
        body: {
          role_name: roleName.trim(),
          description: description.trim() || undefined,
          permissions: matrix
        }
      });
      await onSuccess();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to create role.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalTemplate open={open} title="Create Custom Role" onClose={onClose} maxWidthClass="max-w-3xl">
      <form onSubmit={handleSubmit} className="space-y-3">
        <ErrorAlertBanner message={err} onDismiss={() => setErr(null)} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-semibold">Role Name</label>
            <input required minLength={2} className="dynamics-input" value={roleName} onChange={(e) => setRoleName(e.target.value)} placeholder="e.g. Shift Supervisor" />
          </div>
          <div>
            <label className="text-xs font-semibold">Description</label>
            <input className="dynamics-input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional role notes" />
          </div>
        </div>
        <div className="overflow-x-auto border border-dynamics-border rounded-dynamics">
          <table className="w-full text-xs">
            <thead className="bg-dynamics-rail border-b border-dynamics-border">
              <tr>
                <th className="p-2 text-left">Module</th>
                <th className="p-2">View</th>
                <th className="p-2">Create</th>
                <th className="p-2">Edit</th>
                <th className="p-2">Delete</th>
                <th className="p-2">Approve</th>
                <th className="p-2">Reverse</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-dynamics-border">
              {matrix.map((row, idx) => (
                <tr key={row.module_code}>
                  <td className="p-2 font-medium">{modules.find((m) => m.module_code === row.module_code)?.module_name ?? row.module_code}</td>
                  {(['can_view', 'can_create', 'can_edit', 'can_delete', 'can_approve', 'can_reverse'] as const).map((field) => (
                    <td key={field} className="p-2 text-center">
                      <input type="checkbox" checked={row[field]} onChange={() => toggle(idx, field)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-dynamics-border">
          <button type="button" onClick={onClose} className="dynamics-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="dynamics-btn-primary">{saving ? 'Creating...' : 'Create Role'}</button>
        </div>
      </form>
    </ModalTemplate>
  );
}
