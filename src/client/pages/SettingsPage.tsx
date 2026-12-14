import * as React from 'react';
import {
  api,
  ApiError,
  type ChannelDto,
  type SettingsDto,
} from '@/client/api/client';
import { ChannelIcon } from '@/client/components/ChannelIcon';
import { ChannelSheet } from '@/client/components/ChannelSheet';
import { COMMON_TIMEZONES, CURRENCY_OPTIONS } from '@/client/lib/format';
import { Badge } from '@/components/fabricui/badge';
import { Button } from '@/components/fabricui/button';
import { Checkbox } from '@/components/fabricui/checkbox';
import { Dialog } from '@/components/fabricui/dialog';
import { Field, FieldError, FieldHint, FieldLabel, Input, PasswordStrength } from '@/components/fabricui/input';
import { SecretReveal } from '@/components/fabricui/secret-reveal';
import { Select } from '@/components/fabricui/select';
import { Skeleton } from '@/components/fabricui/skeleton';
import { Segmented } from '@/components/fabricui/tabs';
import { toast } from '@/components/fabricui/toast';

export interface SettingsPageProps {
  onSettingsChanged: () => Promise<void>;
}

const DIGEST_HOUR_OPTIONS = [
  { value: 'null', label: 'Every hour (no digest gate)' },
  ...Array.from({ length: 24 }, (_, h) => ({
    value: String(h),
    label: `${String(h).padStart(2, '0')}:00 local time`,
  })),
];

export function SettingsPage({ onSettingsChanged }: SettingsPageProps) {
  const [settings, setSettings] = React.useState<SettingsDto | null>(null);
  const [channels, setChannels] = React.useState<ChannelDto[]>([]);
  const [loading, setLoading] = React.useState(true);

  // Preferences
  const [timezone, setTimezone] = React.useState('Asia/Shanghai');
  const [digestHour, setDigestHour] = React.useState<string>('8');
  const [defaultCurrency, setDefaultCurrency] = React.useState('CNY');
  const [savingPrefs, setSavingPrefs] = React.useState(false);

  // Security
  const [adminUsername, setAdminUsername] = React.useState('');
  const [currentPassword, setCurrentPassword] = React.useState('');
  const [newPassword, setNewPassword] = React.useState('');
  const [savingSecurity, setSavingSecurity] = React.useState(false);
  const [securityError, setSecurityError] = React.useState<string | null>(null);

  // One-time third-party token
  const [generatedToken, setGeneratedToken] = React.useState<string | null>(null);
  const [tokenRevealed, setTokenRevealed] = React.useState(false);
  const [rotatingToken, setRotatingToken] = React.useState(false);

  // Channel editing sheet
  const [editingChannel, setEditingChannel] = React.useState<ChannelDto | null>(null);
  const [channelSheetOpen, setChannelSheetOpen] = React.useState(false);
  const [testingChannelId, setTestingChannelId] = React.useState<string | null>(null);

  // Backup & Restore
  const [includeSecrets, setIncludeSecrets] = React.useState(false);
  const [exporting, setExporting] = React.useState(false);
  const [restoreMode, setRestoreMode] = React.useState<'merge' | 'replace'>('merge');
  const [restoreFileName, setRestoreFileName] = React.useState<string | null>(null);
  const [restorePayload, setRestorePayload] = React.useState<unknown>(null);
  const [restoring, setRestoring] = React.useState(false);
  const [confirmReplaceOpen, setConfirmReplaceOpen] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const tzOptions = React.useMemo(() => {
    const set = new Set<string>(COMMON_TIMEZONES);
    if (timezone) set.add(timezone);
    return Array.from(set).map((tz) => ({ value: tz, label: tz }));
  }, [timezone]);

  const loadAll = React.useCallback(async () => {
    setLoading(true);
    try {
      const [s, ch] = await Promise.all([api.getSettings(), api.listChannels()]);
      setSettings(s);
      setTimezone(s.timezone);
      setDigestHour(s.digestHour === null ? 'null' : String(s.digestHour));
      setDefaultCurrency(s.defaultCurrency);
      setAdminUsername(s.adminUsername);
      setChannels(ch.items);
    } catch (err) {
      toast.error('Failed to load settings', {
        description: err instanceof ApiError ? err.message : 'Request failed',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleSavePreferences(e: React.FormEvent) {
    e.preventDefault();
    setSavingPrefs(true);
    try {
      const res = await api.updateSettings({
        timezone,
        digestHour: digestHour === 'null' ? null : Number(digestHour),
        defaultCurrency,
      });
      setSettings(res.settings);
      toast.success('Preferences updated');
      await onSettingsChanged();
    } catch (err) {
      toast.error('Update failed', {
        description: err instanceof ApiError ? err.message : 'Unable to save preferences',
      });
    } finally {
      setSavingPrefs(false);
    }
  }

  async function handleSaveSecurity(e: React.FormEvent) {
    e.preventDefault();
    setSecurityError(null);
    if (!adminUsername.trim()) {
      setSecurityError('Admin username cannot be empty.');
      return;
    }
    if (newPassword && newPassword.length < 8) {
      setSecurityError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword && !currentPassword) {
      setSecurityError('Enter your current password to set a new password.');
      return;
    }
    setSavingSecurity(true);
    try {
      const res = await api.updateSettings({
        adminUsername: adminUsername.trim(),
        currentPassword: currentPassword || undefined,
        newPassword: newPassword || undefined,
      });
      setSettings(res.settings);
      setCurrentPassword('');
      setNewPassword('');
      toast.success(res.passwordChanged ? 'Password rotated & session refreshed' : 'Username updated');
      await onSettingsChanged();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Security update failed';
      setSecurityError(msg);
    } finally {
      setSavingSecurity(false);
    }
  }

  async function handleRotateToken() {
    setRotatingToken(true);
    try {
      const res = await api.rotateThirdPartyToken();
      setGeneratedToken(res.token);
      setTokenRevealed(false);
      setSettings((prev) => (prev ? { ...prev, hasThirdPartyToken: true } : prev));
      toast.success('Third-party API token generated', {
        description: 'Copy it now — it will not be shown again after leaving this page.',
      });
    } catch (err) {
      toast.error('Token generation failed', {
        description: err instanceof ApiError ? err.message : 'Unable to generate token',
      });
    } finally {
      setRotatingToken(false);
    }
  }

  async function handleCopyToken() {
    if (!generatedToken) return;
    try {
      await navigator.clipboard.writeText(generatedToken);
      toast.success('Token copied to clipboard');
    } catch {
      toast.error('Clipboard permission denied');
    }
  }

  async function handleQuickTestChannel(ch: ChannelDto) {
    setTestingChannelId(ch.id);
    try {
      const res = await api.testChannel(ch.id);
      if (res.ok) {
        toast.success(`${ch.label} test sent`, {
          description: res.responseExcerpt || 'Delivered',
        });
      } else {
        toast.error(`${ch.label} test failed`, {
          description: res.error || res.responseExcerpt || 'Failed',
        });
      }
    } catch (err) {
      toast.error(`${ch.label} test error`, {
        description: err instanceof ApiError ? err.message : 'Failed',
      });
    } finally {
      setTestingChannelId(null);
    }
  }

  async function handleExport() {
    setExporting(true);
    try {
      const data = await api.exportBackup(includeSecrets);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `substracker-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success('Backup exported');
    } catch (err) {
      toast.error('Export failed', {
        description: err instanceof ApiError ? err.message : 'Unable to export backup',
      });
    } finally {
      setExporting(false);
    }
  }

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      setRestorePayload(parsed);
      setRestoreFileName(file.name);
      toast.info(`Loaded ${file.name}`, { description: 'Ready to restore.' });
    } catch {
      setRestorePayload(null);
      setRestoreFileName(null);
      toast.error('Invalid JSON backup file');
    }
  }

  async function executeRestore() {
    if (!restorePayload) return;
    setRestoring(true);
    try {
      const res = await api.restoreBackup({
        backup: restorePayload,
        mode: restoreMode,
        allowEmpty: true,
      });
      toast.success('Backup restored', {
        description: `${res.restored.subscriptions} subscriptions, ${res.restored.payments} payments, ${res.restored.channels} channels`,
      });
      setRestorePayload(null);
      setRestoreFileName(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await Promise.all([loadAll(), onSettingsChanged()]);
    } catch (err) {
      toast.error('Restore failed', {
        description: err instanceof ApiError ? err.message : 'Unable to restore backup',
      });
    } finally {
      setRestoring(false);
    }
  }

  return (
    <>
      <div className="st-page-head">
        <div>
          <h1 className="st-page-head__title">Settings</h1>
          <p className="st-page-head__sub">
            Workspace timezone, reminder digest hour, notification channels, security, and backups.
          </p>
        </div>
      </div>

      {loading ? (
        <section className="st-panel">
          <Skeleton shape="line" width="35%" />
          <Skeleton shape="block" height={120} />
          <Skeleton shape="block" height={180} />
        </section>
      ) : (
        <div className="st-settings-stack">
          {/* 1. General & Preferences */}
          <form className="st-panel" onSubmit={handleSavePreferences}>
            <div className="st-panel__head st-panel__head--bordered">
              <div>
                <h2 className="st-panel__title">General & Preferences</h2>
                <p className="st-panel__sub">
                  Civil date calculation, daily reminder digest window, and normalized display currency.
                </p>
              </div>
              <Button type="submit" variant="primary" size="sm" disabled={savingPrefs}>
                {savingPrefs ? 'Saving…' : 'Save preferences'}
              </Button>
            </div>

            <div className="st-form-grid--3">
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

              <Field as="div">
                <FieldLabel>Daily digest hour</FieldLabel>
                <Select
                  label="Daily digest hour"
                  options={DIGEST_HOUR_OPTIONS}
                  value={digestHour}
                  onValueChange={setDigestHour}
                />
              </Field>
            </div>

            <FieldHint>
              Daily offset reminders fire during this local hour. Hourly overdue repeat alerts ignore this gate.
            </FieldHint>
          </form>

          {/* 2. Notification Channels (11 channels) */}
          <section className="st-panel">
            <div className="st-panel__head st-panel__head--bordered">
              <div>
                <h2 className="st-panel__title">Notification Channels</h2>
                <p className="st-panel__sub">
                  Up to 11 delivery adapters. Secret keys are write-only and masked in API responses.
                </p>
              </div>
              <Badge size="sm" variant={channels.some((c) => c.enabled) ? 'success' : 'default'} dot>
                {channels.filter((c) => c.enabled).length} / {channels.length} enabled
              </Badge>
            </div>

            <div className="st-channels-grid">
              {channels.map((ch) => {
                const configuredSecrets = Object.values(ch.hasSecret).filter(Boolean).length;
                const totalSecrets = ch.secretFields.length;
                return (
                  <div key={ch.id} className="st-channel-card">
                    <div className="st-channel-card__lead">
                      <span className="st-channel-icon">
                        <ChannelIcon id={ch.id} size={18} />
                      </span>
                      <div className="st-channel-card__meta">
                        <div className="st-channel-card__name">
                          <span>{ch.label}</span>
                          <Badge
                            size="sm"
                            variant={ch.enabled ? 'success' : 'default'}
                            dot={ch.enabled}
                          >
                            {ch.enabled ? 'Enabled' : 'Off'}
                          </Badge>
                        </div>
                        <div className="st-channel-card__sub tabular">
                          {totalSecrets > 0
                            ? `${configuredSecrets}/${totalSecrets} secret(s) set`
                            : 'No secrets required'}
                        </div>
                      </div>
                    </div>
                    <div className="st-row-actions">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={testingChannelId === ch.id}
                        onClick={() => void handleQuickTestChannel(ch)}
                      >
                        {testingChannelId === ch.id ? '…' : 'Test'}
                      </Button>
                      <Button
                        variant="soft"
                        size="sm"
                        onClick={() => {
                          setEditingChannel(ch);
                          setChannelSheetOpen(true);
                        }}
                      >
                        Configure
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 3. Security & Third-Party API Token */}
          <section className="st-panel">
            <div className="st-panel__head st-panel__head--bordered">
              <div>
                <h2 className="st-panel__title">Security & API Token</h2>
                <p className="st-panel__sub">
                  Rotate administrator credentials or issue a Bearer token for external{' '}
                  <span className="mono">POST /api/notify</span> triggers.
                </p>
              </div>
            </div>

            <form className="st-form-stack" onSubmit={handleSaveSecurity}>
              <div className="st-form-grid--3">
                <Field>
                  <FieldLabel>Admin username</FieldLabel>
                  <Input
                    value={adminUsername}
                    onChange={(e) => setAdminUsername(e.target.value)}
                    autoComplete="username"
                  />
                </Field>
                <Field>
                  <FieldLabel>Current password</FieldLabel>
                  <Input
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    autoComplete="current-password"
                    placeholder="Required to change"
                  />
                </Field>
                <Field>
                  <FieldLabel>New password</FieldLabel>
                  <Input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    autoComplete="new-password"
                    placeholder="Minimum 8 characters"
                  />
                </Field>
              </div>
              {newPassword && <PasswordStrength value={newPassword} />}
              {securityError && <FieldError role="alert">{securityError}</FieldError>}

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button type="submit" variant="primary" size="sm" disabled={savingSecurity}>
                  {savingSecurity ? 'Updating…' : 'Update credentials'}
                </Button>
              </div>
            </form>

            <div className="st-divider" />

            <div className="st-form-stack">
              <div className="st-panel__head">
                <div>
                  <h3 className="st-panel__title">Third-party trigger token</h3>
                  <p className="st-panel__sub">
                    Authenticate webhooks via{' '}
                    <span className="mono">Authorization: Bearer &lt;token&gt;</span>.
                  </p>
                </div>
                <div className="st-row-actions">
                  <Badge variant={settings?.hasThirdPartyToken ? 'success' : 'default'} size="sm" dot>
                    {settings?.hasThirdPartyToken ? 'Active' : 'Not configured'}
                  </Badge>
                  <Button
                    variant="soft"
                    size="sm"
                    onClick={() => void handleRotateToken()}
                    disabled={rotatingToken}
                  >
                    {rotatingToken
                      ? 'Generating…'
                      : settings?.hasThirdPartyToken
                        ? 'Rotate token'
                        : 'Generate token'}
                  </Button>
                </div>
              </div>

              {generatedToken && (
                <SecretReveal
                  revealed={tokenRevealed}
                  onRevealedChange={setTokenRevealed}
                  bleed={40}
                  label="Reveal one-time API token"
                >
                  <div className="st-secret-box">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span className="st-secret-box__label">
                        One-time Bearer token (stored as SHA-256 hash)
                      </span>
                      <Button variant="soft" size="sm" onClick={() => void handleCopyToken()}>
                        Copy
                      </Button>
                    </div>
                    <div className="st-secret-box__val" data-veil-cell="">
                      {generatedToken}
                    </div>
                  </div>
                </SecretReveal>
              )}
            </div>
          </section>

          {/* 4. Backup & Restore */}
          <section className="st-panel">
            <div className="st-panel__head st-panel__head--bordered">
              <div>
                <h2 className="st-panel__title">Backup & Restore</h2>
                <p className="st-panel__sub">
                  Export or restore subscriptions, payment records, and channels as JSON. Auth secrets are never exported.
                </p>
              </div>
              <Button variant="soft" size="sm" onClick={() => void handleExport()} disabled={exporting}>
                {exporting ? 'Exporting…' : 'Export JSON backup'}
              </Button>
            </div>

            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              <Checkbox
                checked={includeSecrets}
                onChange={(e) => setIncludeSecrets(e.target.checked)}
              />
              Include notification channel secrets in export
            </label>

            <div className="st-divider" />

            <div className="st-form-stack">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>Restore from JSON</div>
                  <div style={{ fontSize: 12, color: 'var(--fabric-text-dim)' }}>
                    {restoreFileName
                      ? `Selected: ${restoreFileName}`
                      : 'Choose a previously exported SubsTracker v4 backup file.'}
                  </div>
                </div>
                <Segmented
                  options={[
                    { value: 'merge', label: 'Merge' },
                    { value: 'replace', label: 'Replace all' },
                  ]}
                  value={restoreMode}
                  onValueChange={(v) => setRestoreMode(v as 'merge' | 'replace')}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div className="st-row-actions">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={(e) => void handleFileSelected(e)}
                    style={{ display: 'none' }}
                    aria-label="Choose JSON backup file"
                  />
                  <Button
                    variant="soft"
                    size="sm"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    Choose JSON file
                  </Button>
                  {restoreFileName && (
                    <span style={{ fontSize: 12.5, color: 'var(--fabric-text-mid)' }} className="mono">
                      {restoreFileName}
                    </span>
                  )}
                </div>

                {restoreMode === 'replace' ? (
                  <Dialog
                    open={confirmReplaceOpen}
                    onOpenChange={setConfirmReplaceOpen}
                    trigger={
                      <Button
                        variant="danger"
                        size="sm"
                        disabled={!restorePayload || restoring}
                      >
                        {restoring ? 'Restoring…' : 'Replace & restore'}
                      </Button>
                    }
                    title="Replace all existing data?"
                    description={
                      <>
                        This will atomically clear existing subscriptions, payment records, and
                        channel settings before importing <b>{restoreFileName}</b>.
                      </>
                    }
                    onClose={(reason) => {
                      if (reason === 'confirm') {
                        void executeRestore();
                      }
                    }}
                  >
                    <Button variant="ghost" data-close="cancel">
                      Cancel
                    </Button>
                    <Button variant="danger" data-close="confirm">
                      Replace all
                    </Button>
                  </Dialog>
                ) : (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={!restorePayload || restoring}
                    onClick={() => void executeRestore()}
                  >
                    {restoring ? 'Restoring…' : 'Merge & restore'}
                  </Button>
                )}
              </div>
            </div>
          </section>
        </div>
      )}

      <ChannelSheet
        channel={editingChannel}
        open={channelSheetOpen}
        onOpenChange={setChannelSheetOpen}
        onSaved={loadAll}
      />
    </>
  );
}
