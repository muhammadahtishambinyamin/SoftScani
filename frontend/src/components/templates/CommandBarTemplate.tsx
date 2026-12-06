import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { IconDefinition } from '@fortawesome/fontawesome-svg-core';

export interface CommandBarAction {
  key: string;
  label: string;
  icon: IconDefinition;
  primary?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

interface CommandBarTemplateProps {
  title: string;
  subtitle?: string;
  actions?: CommandBarAction[];
}

export function CommandBarTemplate({ title, subtitle, actions = [] }: CommandBarTemplateProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-base font-semibold text-dynamics-text leading-tight">{title}</h1>
        {subtitle && <p className="text-xs text-dynamics-textMuted">{subtitle}</p>}
      </div>

      {actions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {actions.map((action) => (
            <button
              key={action.key}
              type="button"
              disabled={action.disabled}
              onClick={action.onClick}
              className={action.primary ? 'dynamics-btn-primary' : 'dynamics-btn-secondary'}
            >
              <FontAwesomeIcon icon={action.icon} />
              <span>{action.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
