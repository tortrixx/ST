import * as React from 'react';
import { api, ApiError, type AuthSession } from '@/client/api/client';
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

export function AuthGate({ session, theme, onToggleTheme, onAuthenticated }: AuthGateProps) {
  const isSetup = session.setupRequired;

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
  const [error, setError] = React.useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedUser = username.trim();
    if (!trimmedUser) {
      setError('Username is required.');
      return;
    }
    if (!password) {
      setError('Password is required.');
      return;
    }
    if (isSetup) {
      if (password.length < 8) {
        setError('Use at least 8 characters for the admin password.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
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
        toast.success('Workspace initialized', { description: `Signed in as ${trimmedUser}` });
      } else {
        await api.login({ username: trimmedUser, password });
        toast.success('Signed in');
      }
      await onAuthenticated();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Authentication failed';
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="st-auth-page">
      <div className="st-auth-card">
        <div className="st-auth-card__head">
          <div className="st-brand">
            <span className="st-brand__mark" aria-hidden="true">ST</span>
            <span className="st-brand__title">SubsTracker</span>
          </div>
          <Button variant="ghost" size="sm" onClick={onToggleTheme} aria-label="Toggle color theme">
            {theme === 'dark' ? 'Light mode' : 'Dark mode'}
          </Button>
        </div>

        <div>
          <h1 className="st-auth-card__title">
            {isSetup ? 'Initialize workspace' : 'Sign in to SubsTracker'}
          </h1>
          <p className="st-auth-card__desc">
            {isSetup
              ? 'Create your administrator account and default billing preferences. No default password is pre-configured.'
              : 'Enter your administrator credentials to manage subscriptions and reminder channels.'}
          </p>
        </div>

        <form className="st-form-stack" onSubmit={handleSubmit}>
          <Field>
            <FieldLabel>Username</FieldLabel>
            <Input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              placeholder="admin"
              required
            />
          </Field>

          <Field>
            <FieldLabel>Password</FieldLabel>
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={isSetup ? 'new-password' : 'current-password'}
              placeholder={isSetup ? 'Minimum 8 characters' : 'Enter password'}
              required
            />
            {isSetup && <PasswordStrength value={password} />}
          </Field>

          {isSetup && (
            <>
              <Field>
                <FieldLabel>Confirm password</FieldLabel>
                <Input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder="Re-enter password"
                  aria-invalid={confirmPassword.length > 0 && confirmPassword !== password ? 'true' : undefined}
                  required
                />
              </Field>

              <div className="st-form-grid">
                <Field as="div">
                  <FieldLabel>Timezone</FieldLabel>
                  <Select
                    label="Timezone"
                    options={tzOptions}
                    value={timezone}
                    onValueChange={setTimezone}
                  />
                </Field>

                <Field as="div">
                  <FieldLabel>Default currency</FieldLabel>
                  <Select
                    label="Default currency"
                    options={CURRENCY_OPTIONS}
                    value={defaultCurrency}
                    onValueChange={setDefaultCurrency}
                  />
                </Field>
              </div>
              <FieldHint>Preferences can be adjusted anytime in Settings.</FieldHint>
            </>
          )}

          {error && <FieldError role="alert">{error}</FieldError>}

          <Button type="submit" variant="primary" size="lg" disabled={submitting}>
            {submitting
              ? isSetup
                ? 'Creating workspace…'
                : 'Signing in…'
              : isSetup
                ? 'Create admin & continue'
                : 'Sign in'}
          </Button>
        </form>
      </div>
    </div>
  );
}
