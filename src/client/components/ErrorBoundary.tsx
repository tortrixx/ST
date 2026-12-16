import * as React from 'react';
import { t } from '@/client/i18n';
import { BrandMark } from '@/client/components/BrandMark';

interface ErrorBoundaryState {
  hasError: boolean;
}

/** Catches render errors in the SPA and offers a safe reload instead of a blank page. */
export class ErrorBoundary extends React.Component<React.PropsWithChildren, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('Unhandled UI error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="st-error-page" role="alert">
          <div className="st-error-card">
            <span className="st-brand__mark" aria-hidden="true">
              <BrandMark />
            </span>
            <h1 className="st-error-card__title">{t('error.boundaryTitle')}</h1>
            <p className="st-error-card__desc">{t('error.boundaryDescription')}</p>
            <button
              type="button"
              className="st-error-card__btn"
              onClick={() => window.location.reload()}
            >
              {t('error.reload')}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
