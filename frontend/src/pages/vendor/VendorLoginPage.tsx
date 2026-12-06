import React, { useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faLock, faPrint, faRightToBracket } from '@fortawesome/free-solid-svg-icons';
import { ErrorAlertBanner } from '../../components/templates/ErrorAlertBanner';
import { apiRequest } from '../../lib/apiClient';
import { supabase } from '../../lib/supabase';
import { VendorBootstrapData } from './types';

interface VendorLoginPageProps {
  initialError?: string | null;
  onAuthenticated: (token: string, bootstrap: VendorBootstrapData) => void;
}

export function VendorLoginPage({ initialError = null, onAuthenticated }: VendorLoginPageProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(initialError);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setLoading(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error || !data.session) {
        throw new Error(error?.message || 'Sign-in failed.');
      }

      const token = data.session.access_token;
      const boot = await apiRequest<VendorBootstrapData & { ok: true }>('/api/vendor/me', {
        method: 'GET',
        token
      });

      onAuthenticated(token, boot);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to sign into Vendor Portal.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-dynamics-canvas p-4">
      <div className="dynamics-card w-full max-w-md overflow-hidden">
        <div className="bg-dynamics-blue text-white px-5 py-4 flex items-center gap-3">
          <FontAwesomeIcon icon={faPrint} className="text-lg" />
          <div>
            <h1 className="text-base font-semibold leading-tight">SoftScani Vendor Portal</h1>
            <p className="text-xs text-white/85">Print Queue, Multi-Printer &amp; Shop Accounting</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <ErrorAlertBanner title="Sign-In Error" message={errorMsg} onDismiss={() => setErrorMsg(null)} />

          <div>
            <label className="block text-xs font-semibold text-dynamics-textMuted mb-1">Staff Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="owner@printshop.com"
              className="dynamics-input"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-dynamics-textMuted mb-1">Password</label>
            <div className="relative">
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="dynamics-input pr-8"
              />
              <FontAwesomeIcon icon={faLock} className="absolute right-2.5 top-2.5 text-xs text-dynamics-textMuted" />
            </div>
          </div>

          <button type="submit" disabled={loading} className="dynamics-btn-primary w-full justify-center">
            <FontAwesomeIcon icon={faRightToBracket} />
            <span>{loading ? 'Signing In...' : 'Sign In to Vendor Portal'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
