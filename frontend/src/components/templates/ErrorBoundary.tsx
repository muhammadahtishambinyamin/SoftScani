import React from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faRotateRight, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error.message || 'An unexpected application error occurred.' };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('ErrorBoundary caught error:', error, info.componentStack);
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-dynamics-canvas p-6">
          <div className="dynamics-card max-w-md w-full p-6 space-y-4">
            <div className="flex items-center gap-3 text-dynamics-danger">
              <FontAwesomeIcon icon={faTriangleExclamation} className="text-xl" />
              <h1 className="text-base font-semibold">Application Error</h1>
            </div>
            <p className="text-sm text-dynamics-textMuted">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="dynamics-btn-primary"
            >
              <FontAwesomeIcon icon={faRotateRight} />
              Reload Application
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
