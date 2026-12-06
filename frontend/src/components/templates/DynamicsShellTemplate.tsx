import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { IconDefinition } from '@fortawesome/fontawesome-svg-core';
import { faBars, faShieldHalved, faXmark } from '@fortawesome/free-solid-svg-icons';

export interface DynamicsNavItem {
  key: string;
  label: string;
  to: string;
  icon: IconDefinition;
  active?: boolean;
}

interface DynamicsShellTemplateProps {
  appTitle: string;
  portalLabel: string;
  navItems: DynamicsNavItem[];
  userLabel?: string;
  commandBar?: React.ReactNode;
  children: React.ReactNode;
}

export function DynamicsShellTemplate({
  appTitle,
  portalLabel,
  navItems,
  userLabel,
  commandBar,
  children
}: DynamicsShellTemplateProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="min-h-screen flex flex-col bg-dynamics-canvas text-dynamics-text">
      {/* Top 48px Microsoft Dynamics Suite Header */}
      <header className="h-12 bg-dynamics-blue text-white flex items-center justify-between px-3 sm:px-4 shrink-0 border-b border-dynamics-blueDark">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setMobileOpen(!mobileOpen)}
            aria-label="Toggle navigation"
            className="lg:hidden p-1.5 hover:bg-dynamics-blueHover rounded-dynamics"
          >
            <FontAwesomeIcon icon={mobileOpen ? faXmark : faBars} />
          </button>
          <img src="/icon-192.png" alt="SoftScani" className="w-7 h-7 rounded-dynamics object-cover shrink-0 bg-[#0D1117]" />
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-semibold tracking-tight text-sm sm:text-base shrink-0">{appTitle}</span>
            <span className="hidden sm:inline-block text-xs px-2 py-0.5 bg-white/15 rounded-dynamics truncate max-w-[260px]">
              {portalLabel}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 text-xs shrink-0">
          <FontAwesomeIcon icon={faShieldHalved} className="opacity-85" />
          <span className="truncate max-w-[160px]">{userLabel ?? 'Session Ready'}</span>
        </div>
      </header>

      <div className="flex-1 flex min-h-0 relative">
        {/* Left Navigation Rail */}
        <aside
          className={`${
            mobileOpen ? 'translate-x-0' : '-translate-x-full'
          } lg:translate-x-0 fixed lg:static inset-y-12 left-0 z-30 w-60 bg-dynamics-rail border-r border-dynamics-border transition-transform duration-150 ease-out overflow-y-auto shrink-0`}
        >
          <nav className="py-2">
            {navItems.map((item) => (
              <Link
                key={item.key}
                to={item.to}
                onClick={() => setMobileOpen(false)}
                className={`flex items-center gap-3 px-4 py-2.5 text-sm border-l-2 transition-colors ${
                  item.active
                    ? 'bg-dynamics-surface border-dynamics-blue font-semibold text-dynamics-blue'
                    : 'border-transparent text-dynamics-text hover:bg-dynamics-border/60'
                }`}
              >
                <FontAwesomeIcon icon={item.icon} className="w-4 text-center" />
                <span className="truncate">{item.label}</span>
              </Link>
            ))}
          </nav>
        </aside>

        {/* Main Workspace Canvas */}
        <div className="flex-1 flex flex-col min-w-0">
          {commandBar && (
            <div className="bg-dynamics-surface border-b border-dynamics-border px-4 py-2 shrink-0">
              {commandBar}
            </div>
          )}
          <main className="flex-1 p-4 sm:p-5 overflow-auto">{children}</main>
        </div>
      </div>
    </div>
  );
}
