import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCircleExclamation, faXmark } from '@fortawesome/free-solid-svg-icons';

interface ErrorAlertBannerProps {
  title?: string;
  message: string | null;
  onDismiss?: () => void;
}

export function ErrorAlertBanner({
  title = 'Action Failed',
  message,
  onDismiss
}: ErrorAlertBannerProps) {
  if (!message) return null;

  return (
    <div
      role="alert"
      className="flex items-start justify-between gap-3 px-3.5 py-2.5 bg-dynamics-dangerBg border border-dynamics-danger/30 rounded-dynamicsMd text-sm text-dynamics-text"
    >
      <div className="flex items-start gap-2.5">
        <FontAwesomeIcon icon={faCircleExclamation} className="text-dynamics-danger mt-0.5" />
        <div>
          <span className="font-semibold mr-1.5">{title}:</span>
          <span className="text-dynamics-textMuted">{message}</span>
        </div>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss error"
          className="text-dynamics-textMuted hover:text-dynamics-text p-0.5"
        >
          <FontAwesomeIcon icon={faXmark} />
        </button>
      )}
    </div>
  );
}
