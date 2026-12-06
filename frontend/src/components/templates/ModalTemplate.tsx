import React from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faXmark } from '@fortawesome/free-solid-svg-icons';

interface ModalTemplateProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidthClass?: string;
}

export function ModalTemplate({
  open,
  title,
  subtitle,
  onClose,
  children,
  maxWidthClass = 'max-w-2xl'
}: ModalTemplateProps) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 overflow-y-auto"
    >
      <div className={`dynamics-card w-full ${maxWidthClass} max-h-[90vh] flex flex-col`}>
        <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-dynamics-border bg-dynamics-rail">
          <div>
            <h2 className="text-sm font-semibold text-dynamics-text">{title}</h2>
            {subtitle && <p className="text-xs text-dynamics-textMuted mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="text-dynamics-textMuted hover:text-dynamics-text p-1"
          >
            <FontAwesomeIcon icon={faXmark} />
          </button>
        </div>
        <div className="p-4 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
