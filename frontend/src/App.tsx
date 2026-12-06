import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from './components/templates/ErrorBoundary';
import { apiRequest } from './lib/apiClient';
import { encodePortalRoute } from './lib/encryptedRouter';
import { supabase } from './lib/supabase';
import { AdminLoginPage, PlatformAdminProfile } from './pages/admin/AdminLoginPage';
import { AdminPortal } from './pages/admin/AdminPortal';
import { CustomerKioskPage } from './pages/kiosk/CustomerKioskPage';
import { VendorBootstrapData } from './pages/vendor/types';
import { VendorLoginPage } from './pages/vendor/VendorLoginPage';
import { VendorPortal } from './pages/vendor/VendorPortal';

function AdminRouteGuard() {
  const [checking, setChecking] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [admin, setAdmin] = useState<PlatformAdminProfile | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (error) throw new Error(error.message);
        const sessionToken = data.session?.access_token;
        if (!sessionToken) {
          if (active) setChecking(false);
          return;
        }
        const res = await apiRequest<{ ok: true; admin: PlatformAdminProfile }>('/api/admin/me', {
          method: 'GET',
          token: sessionToken
        });
        if (active) {
          setToken(sessionToken);
          setAdmin(res.admin);
          setSessionError(null);
        }
      } catch (err) {
        console.error('Admin session verification failed:', err);
        if (active) {
          setToken(null);
          setAdmin(null);
          setSessionError(err instanceof Error ? err.message : 'Unable to verify Super-Admin session.');
        }
      } finally {
        if (active) setChecking(false);
      }
    }
    void restoreSession();
    return () => {
      active = false;
    };
  }, []);

  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-dynamics-canvas text-sm text-dynamics-textMuted">
        Verifying Super-Admin session...
      </div>
    );
  }

  if (!token || !admin) {
    return (
      <AdminLoginPage
        initialError={sessionError}
        onAuthenticated={(newToken, newAdmin) => {
          setSessionError(null);
          setToken(newToken);
          setAdmin(newAdmin);
        }}
      />
    );
  }

  return (
    <AdminPortal
      token={token}
      admin={admin}
      onLogout={() => {
        setToken(null);
        setAdmin(null);
      }}
    />
  );
}

function VendorRouteGuard() {
  const [checking, setChecking] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [bootstrap, setBootstrap] = useState<VendorBootstrapData | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const loadBootstrap = useCallback(async (sessionToken: string) => {
    const res = await apiRequest<VendorBootstrapData & { ok: true }>('/api/vendor/me', {
      method: 'GET',
      token: sessionToken
    });
    setBootstrap({
      user: res.user,
      shops: res.shops,
      subscription: res.subscription,
      coa: res.coa,
      accountSettings: res.accountSettings
    });
  }, []);

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (error) throw new Error(error.message);
        const sessionToken = data.session?.access_token;
        if (!sessionToken) {
          if (active) setChecking(false);
          return;
        }
        const res = await apiRequest<VendorBootstrapData & { ok: true }>('/api/vendor/me', {
          method: 'GET',
          token: sessionToken
        });
        if (active) {
          setToken(sessionToken);
          setBootstrap({
            user: res.user,
            shops: res.shops,
            subscription: res.subscription,
            coa: res.coa,
            accountSettings: res.accountSettings
          });
          setSessionError(null);
        }
      } catch (err) {
        console.error('Vendor session verification failed:', err);
        if (active) {
          setToken(null);
          setBootstrap(null);
          setSessionError(err instanceof Error ? err.message : 'Unable to verify Vendor session.');
        }
      } finally {
        if (active) setChecking(false);
      }
    }
    void restoreSession();
    return () => {
      active = false;
    };
  }, []);

  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-dynamics-canvas text-sm text-dynamics-textMuted">
        Verifying Vendor session...
      </div>
    );
  }

  if (!token || !bootstrap) {
    return (
      <VendorLoginPage
        initialError={sessionError}
        onAuthenticated={(newToken, boot) => {
          setSessionError(null);
          setToken(newToken);
          setBootstrap(boot);
        }}
      />
    );
  }

  return (
    <VendorPortal
      token={token}
      bootstrap={bootstrap}
      onRefreshBootstrap={() => loadBootstrap(token)}
      onLogout={() => {
        setToken(null);
        setBootstrap(null);
      }}
    />
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<CustomerKioskPage />} />
          <Route path="/v/:token" element={<VendorRouteGuard />} />
          <Route path="/a/:token" element={<AdminRouteGuard />} />
          <Route path="/vendor" element={<Navigate to={encodePortalRoute('vendor', 'QUEUE_MONITOR')} replace />} />
          <Route path="/admin" element={<Navigate to={encodePortalRoute('admin', 'ADMIN_OVERVIEW')} replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </ErrorBoundary>
  );
}

export default App;
