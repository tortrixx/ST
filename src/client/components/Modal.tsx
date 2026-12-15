import * as React from 'react';

export interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  footerLeading?: React.ReactNode;
  onSubmit?: (e: React.FormEvent<HTMLFormElement>) => void;
  /** md ≈ 640px (single column), lg ≈ 940px (two columns). */
  size?: 'md' | 'lg';
  className?: string;
  bodyClassName?: string;
  closeLabel: string;
  /** When false, Escape / backdrop / close button are ignored (e.g. while saving). */
  dismissible?: boolean;
  /** Element focused when the modal opens; falls back to the first field. */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  /** Extra content rendered in the header under the title (e.g. badges). */
  headerExtra?: React.ReactNode;
  /** Stable hook for end-to-end tests. */
  testId?: string;
  /** Change this value to re-run initial focus (e.g. when async content finishes loading). */
  focusKey?: unknown;
  /** Optional autocomplete policy for the modal's form (e.g. channel secrets opt out entirely). */
  formAutoComplete?: string;
}

const CLOSE_ICON = (
  <svg className="icon icon--sm" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M18.9991 19L5 5.00098" />
    <path d="M19 5L5.00092 18.999" />
  </svg>
);

/**
 * Accessible centered modal built on the native <dialog> element:
 * - showModal() provides top-layer stacking, focus trapping and inert background
 * - Escape / backdrop click close unless `dismissible` is false
 * - focus returns to the previously focused element on close
 * - page scroll is locked while open, body content scrolls inside the panel
 * - the whole panel is a form so Enter submits and footer buttons can submit
 */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  footerLeading,
  onSubmit,
  size = 'md',
  className,
  bodyClassName,
  closeLabel,
  dismissible = true,
  initialFocusRef,
  headerExtra,
  testId,
  focusKey,
  formAutoComplete,
}: ModalProps) {
  const dialogRef = React.useRef<HTMLDialogElement>(null);
  const formRef = React.useRef<HTMLFormElement>(null);
  const titleId = React.useId();
  const descId = React.useId();
  const dismissibleRef = React.useRef(dismissible);
  const onOpenChangeRef = React.useRef(onOpenChange);
  const openRef = React.useRef(open);
  const restoreFocusRef = React.useRef<HTMLElement | null>(null);

  React.useLayoutEffect(() => {
    dismissibleRef.current = dismissible;
    onOpenChangeRef.current = onOpenChange;
    openRef.current = open;
  });

  const requestClose = React.useCallback(() => {
    if (!dismissibleRef.current) return;
    onOpenChangeRef.current(false);
  }, []);

  const focusInitial = React.useCallback((force = false) => {
    const dialog = dialogRef.current;
    if (!dialog || !dialog.open) return;
    // When re-running focus after async content loads, never steal focus if the user has already
    // moved to another control inside the dialog (e.g. scrolled down and focused Delete).
    const active = document.activeElement;
    const onFallback =
      !active ||
      active === document.body ||
      active === dialog ||
      !dialog.contains(active) ||
      active.classList.contains('st-modal__close');
    if (!force && !onFallback) return;
    const preferred = initialFocusRef?.current;
    const target =
      preferred && dialog.contains(preferred)
        ? preferred
        : dialog.querySelector<HTMLElement>(
            'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])',
          ) ?? dialog.querySelector<HTMLElement>('.st-modal__close');
    target?.focus({ preventScroll: true });
  }, [initialFocusRef]);

  // Sync the `open` prop with the native dialog.
  React.useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        restoreFocusRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        dialog.showModal();
        document.documentElement.classList.add('st-modal-open');
        window.requestAnimationFrame(() => {
          focusInitial(true);
        });
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, focusInitial]);

  // Ctrl/Cmd+Enter submits from anywhere in the modal (header close button, footer buttons, fields),
  // matching the footer hint and docs; Escape/backdrop handling stays native.
  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key !== 'Enter' || event.defaultPrevented) return;
      const form = formRef.current;
      if (!form || !dialogRef.current?.open) return;
      event.preventDefault();
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  // Re-attempt initial focus when async content (e.g. an edit form) finishes loading.
  React.useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog?.open) return;
    const raf = window.requestAnimationFrame(() => focusInitial(false));
    return () => window.cancelAnimationFrame(raf);
  }, [open, focusKey, focusInitial]);

  // Clean up on unmount (e.g. navigating away while open).
  React.useEffect(() => {
    const dialog = dialogRef.current;
    return () => {
      document.documentElement.classList.remove('st-modal-open');
      if (dialog?.open) dialog.close();
    };
  }, []);

  const handleNativeClose = React.useCallback(() => {
    document.documentElement.classList.remove('st-modal-open');
    const previous = restoreFocusRef.current;
    restoreFocusRef.current = null;
    if (previous && document.contains(previous)) {
      window.requestAnimationFrame(() => previous.focus({ preventScroll: true }));
    }
    // If the dialog closed without the parent flipping `open`, tell the parent.
    if (openRef.current) onOpenChangeRef.current(false);
  }, []);

  const handleCancel = React.useCallback(
    (event: React.SyntheticEvent<HTMLDialogElement>) => {
      event.preventDefault();
      requestClose();
    },
    [requestClose],
  );

  const handleBackdropClick = React.useCallback(
    (event: React.MouseEvent<HTMLDialogElement>) => {
      if (event.target === event.currentTarget) requestClose();
    },
    [requestClose],
  );

  const handleSubmit = React.useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      onSubmit?.(event);
    },
    [onSubmit],
  );

  return (
    <dialog
      ref={dialogRef}
      className={['st-modal', `st-modal--${size}`, className].filter(Boolean).join(' ')}
      data-testid={testId}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={handleCancel}
      onClose={handleNativeClose}
      onClick={handleBackdropClick}
    >
      <form
        ref={formRef}
        className="st-modal__panel"
        onSubmit={handleSubmit}
        noValidate
        autoComplete={formAutoComplete}
      >
        <header className="st-modal__head">
          <div className="st-modal__heading">
            <div className="st-modal__title-row">
              <h2 className="st-modal__title" id={titleId}>
                {title}
              </h2>
              {headerExtra}
            </div>
            {description && (
              <p className="st-modal__desc" id={descId}>
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            className="st-modal__close"
            aria-label={closeLabel}
            onClick={requestClose}
            disabled={!dismissible}
          >
            {CLOSE_ICON}
          </button>
        </header>
        <div className={['st-modal__body', bodyClassName].filter(Boolean).join(' ')}>{children}</div>
        {footer && (
          <footer className="st-modal__foot">
            <div className="st-modal__foot-leading">{footerLeading}</div>
            <div className="st-modal__foot-actions">{footer}</div>
          </footer>
        )}
      </form>
    </dialog>
  );
}
