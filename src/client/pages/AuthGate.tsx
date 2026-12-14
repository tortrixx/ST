import * as React from 'react';
import { api, type AuthSession } from '@/client/api/client';
import { LanguageSwitch } from '@/client/components/LanguageSwitch';
import { useT, type MessageKey } from '@/client/i18n';
import { getErrorMessage } from '@/client/lib/errors';
import { COMMON_TIMEZONES, CURRENCY_OPTIONS } from '@/client/lib/format';
import { Button } from '@/components/fabricui/button';
import { Field, FieldError, FieldHint, FieldLabel, Input, PasswordStrength } from '@/components/fabricui/input';
import { Select } from '@/components/fabricui/select';
import { toast } from '@/components/fabricui/toast';

export interface AuthGateProps {
  session: AuthSession;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onAuthenticated: () => Promise<void> | void;
}

type AuthError =
  | { kind: 'key'; key: MessageKey }
  | { kind: 'api'; err: unknown; fallback: MessageKey };

export function AuthGate({ session, theme, onToggleTheme, onAuthenticated }: AuthGateProps) {
  const t = useT();
  const isSetup = session.setupRequired;
  const themeLabel = theme === 'dark' ? t('theme.switchToLight') : t('theme.switchToDark');

  const detectedTz = React.useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
    } catch {
      return 'Asia/Shanghai';
    }
  }, []);

  const tzOptions = React.useMemo(() => {
    const list = new Set<string>(COMMON_TIMEZONES);
    if (detectedTz) list.add(detectedTz);
    return Array.from(list).map((tz) => ({ value: tz, label: tz }));
  }, [detectedTz]);

  const [username, setUsername] = React.useState(session.username || 'admin');
  const [password, setPassword] = React.useState('');
  const [confirmPassword, setConfirmPassword] = React.useState('');
  const [timezone, setTimezone] = React.useState(detectedTz);
  const [defaultCurrency, setDefaultCurrency] = React.useState('CNY');
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<AuthError | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedUser = username.trim();
    if (!trimmedUser) {
      setError({ kind: 'key', key: 'auth.error.usernameRequired' });
      return;
    }
    if (!password) {
      setError({ kind: 'key', key: 'auth.error.passwordRequired' });
      return;
    }
    if (isSetup) {
      if (password.length < 8) {
        setError({ kind: 'key', key: 'auth.error.passwordTooShort' });
        return;
      }
      if (password !== confirmPassword) {
        setError({ kind: 'key', key: 'auth.error.passwordMismatch' });
        return;
      }
    }

    setSubmitting(true);
    try {
      if (isSetup) {
        await api.setup({
          username: trimmedUser,
          password,
          timezone,
          defaultCurrency,
        });
        toast.success(t('auth.toast.setupTitle'), {
          description: t('auth.toast.setupDesc', { username: trimmedUser }),
        });
      } else {
        await api.login({ username: trimmedUser, password });
        toast.success(t('auth.toast.signedIn'));
      }
      await onAuthenticated();
    } catch (err) {
      setError({ kind: 'api', err, fallback: 'auth.error.failed' });
    } finally {
      setSubmitting(false);
    }
  }

  // Resolve at render time so switching languages re-translates an existing error.
  const errorText = error
    ? error.kind === 'key'
      ? t(error.key)
      : getErrorMessage(error.err, error.fallback)
    : null;

  return (
    <div className="st-auth-page">
      <div className="st-auth-card">
        <div className="st-auth-card__head">
          <div className="st-brand">
            <span className="st-brand__mark" aria-hidden="true">ST</span>
            <span className="st-brand__title">SubsTracker</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <LanguageSwitch />
            <Button variant="ghost" size="sm" onClick={onToggleTheme} title={themeLabel}>
              {theme === 'dark' ? t('theme.light') : t('theme.dark')}
            </Button>
          </div>
        </div>

        <div>
          <h1 className="st-auth-card__title">
            {isSetup ? t('auth.title.setup') : t('auth.title.login')}
          </h1>
          <p className="st-auth-card__desc">
            {isSetup
              ? t('auth.desc.setup')
              : t('auth.desc.login')}
          </p>
        </div>

        <form className="st-form-stack" onSubmit={handleSubmit} noValidate>
          <Field>
            <FieldLabel>{t('auth.field.username')}</FieldLabel>
            <Input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              placeholder={t('auth.placeholder.username')}
              required
            />
          </Field>

          <Field>
            <FieldLabel>{t('auth.field.password')}</FieldLabel>
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={isSetup ? 'new-password' : 'current-password'}
              placeholder={
                isSetup
                  ? t('auth.placeholder.passwordSetup')
                  : t('auth.placeholder.passwordLogin')
              }
              required
            />
            {isSetup && <PasswordStrength value={password} />}
          </Field>

          {isSetup && (
            <>
              <Field>
                <FieldLabel>{t('auth.field.confirmPassword')}</FieldLabel>
                <Input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder={t('auth.placeholder.confirmPassword')}
                  aria-invalid={confirmPassword.length > 0 && confirmPassword !== password ? 'true' : undefined}
                  required
                />
              </Field>

              <div className="st-form-grid">
                <Field as="div">
                  <FieldLabel>{t('auth.field.timezone')}</FieldLabel>
                  <Select
                    label={t('auth.field.timezone')}
                    options={tzOptions}
                    value={timezone}
                    onValueChange={setTimezone}
                  />
                </Field>

                <Field as="div">
                  <FieldLabel>{t('auth.field.defaultCurrency')}</FieldLabel>
                  <Select
                    label={t('auth.field.defaultCurrency')}
                    options={CURRENCY_OPTIONS}
                    value={defaultCurrency}
                    onValueChange={setDefaultCurrency}
                  />
                </Field>
              </div>
              <FieldHint>{t('auth.hint.preferences')}</FieldHint>
            </>
          )}

          {errorText && <FieldError role="alert">{errorText}</FieldError>}

          <Button type="submit" variant="primary" size="lg" disabled={submitting}>
            {submitting
              ? isSetup
                ? t('auth.action.creating')
                : t('auth.action.signingIn')
              : isSetup
                ? t('auth.action.createAdmin')
                : t('auth.action.signIn')}
          </Button>
        </form>
      </div>
    </div>
  );
}
