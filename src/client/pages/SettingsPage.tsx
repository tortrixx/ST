import * as React from 'react';
import {
  api,
  type ChannelDto,
  type SettingsDto,
} from '@/client/api/client';
import Download from 'kubai-icons-react/line/icons/download';
import Upload from 'kubai-icons-react/line/icons/upload';
import { KubaiLine } from '@/client/components/AppIcons';
import { ChannelIcon } from '@/client/components/ChannelIcon';
import { ChannelSheet } from '@/client/components/ChannelSheet';
import { t as translate, useT, type MessageKey } from '@/client/i18n';
import { formatChannelLabel } from '@/client/lib/channel-labels';
import { describeChannelFailure, getErrorMessage } from '@/client/lib/errors';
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

type SecurityError =
  | { kind: 'key'; key: MessageKey }
  | { kind: 'api'; err: unknown; fallback: MessageKey };

export function SettingsPage({ onSettingsChanged }: SettingsPageProps) {
  const t = useT();
  const [settings, setSettings] = React.useState<SettingsDto | null>(null);
  const [channels, setChannels] = React.useState<ChannelDto[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const loadVersionRef = React.useRef(0);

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
  const [securityError, setSecurityError] = React.useState<SecurityError | null>(null);

  // One-time third-party token
  const [generatedToken, setGeneratedToken] = React.useState<string | null>(null);
  const [tokenRevealed, setTokenRevealed] = React.useState(false);
  const [rotatingToken, setRotatingToken] = React.useState(false);

  // Channel editing dialog
  const [editingChannel, setEditingChannel] = React.useState<ChannelDto | null>(null);
  const [channelSheetOpen, setChannelSheetOpen] = React.useState(false);
  const [testingChannelId, setTestingChannelId] = React.useState<string | null>(null);

  // Backup & Restore
  const [includeSecrets, setIncludeSecrets] = React.useState(false);
  const [exporting, setExporting] = React.useState(false);
  const [restoreMode, setRestoreMode] = React.useState<'merge' | 'replace'>('merge');
  const [restoreFileName, setRestoreFileName] = React.useState<string | null>(null);
  const [restorePayload, setRestorePayload] = React.useState<unknown>(null);
  const [allowEmpty, setAllowEmpty] = React.useState(false);
  const fileVersion = React.useRef(0);
  const restoreCount = restorePayload && typeof restorePayload === 'object' &&
    'subscriptions' in restorePayload && Array.isArray(restorePayload.subscriptions)
    ? restorePayload.subscriptions.length : null;
  const emptyReplace = restoreMode === 'replace' && restoreCount === 0;
  const [restoring, setRestoring] = React.useState(false);
  const [confirmReplaceOpen, setConfirmReplaceOpen] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const tzOptions = React.useMemo(() => {
    const set = new Set<string>(COMMON_TIMEZONES);
    if (timezone) set.add(timezone);
    return Array.from(set).map((tz) => ({ value: tz, label: tz }));
  }, [timezone]);

  const digestHourOptions = React.useMemo(
    () => [
      { value: 'null', label: t('settings.digest.everyHour') },
      ...Array.from({ length: 24 }, (_, h) => ({
        value: String(h),
        label: t('settings.digest.hourOption', { hour: String(h).padStart(2, '0') }),
      })),
    ],
    [t],
  );

  // Stable callback: translates at call time so switching language does not
  // reload the page and discard unsaved form edits.
  const loadAll = React.useCallback(async () => {
    const version = ++loadVersionRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const [s, ch] = await Promise.all([api.getSettings(), api.listChannels()]);
      if (version !== loadVersionRef.current) return;
      setSettings(s);
      setTimezone(s.timezone);
      setDigestHour(s.digestHour === null ? 'null' : String(s.digestHour));
      setDefaultCurrency(s.defaultCurrency);
      setAdminUsername(s.adminUsername);
      setChannels(ch.items);
    } catch (err) {
      if (version !== loadVersionRef.current) return;
      const msg = getErrorMessage(err, 'settings.toast.unableLoad');
      setLoadError(msg);
      toast.error(translate('settings.toast.loadFailed'), {
        description: msg,
      });
    } finally {
      if (version === loadVersionRef.current) setLoading(false);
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
      toast.success(t('settings.toast.prefsSaved'));
      await onSettingsChanged();
    } catch (err) {
      toast.error(t('settings.toast.updateFailed'), {
        description: getErrorMessage(err, 'settings.toast.unableSavePrefs'),
      });
    } finally {
      setSavingPrefs(false);
    }
  }

  async function handleSaveSecurity(e: React.FormEvent) {
    e.preventDefault();
    setSecurityError(null);
    if (!adminUsername.trim()) {
      setSecurityError({ kind: 'key', key: 'settings.error.usernameRequired' });
      return;
    }
    if (newPassword && newPassword.length < 8) {
      setSecurityError({ kind: 'key', key: 'settings.error.passwordTooShort' });
      return;
    }
    if (newPassword && !currentPassword) {
      setSecurityError({ kind: 'key', key: 'settings.error.currentPasswordRequired' });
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
      toast.success(
        res.passwordChanged
          ? t('settings.toast.passwordRotated')
          : t('settings.toast.usernameUpdated'),
      );
      await onSettingsChanged();
    } catch (err) {
      setSecurityError({
        kind: 'api',
        err,
        fallback: 'settings.error.securityUpdateFailed',
      });
    } finally {
      setSavingSecurity(false);
    }
  }

  // Resolve at render time so a live language switch re-translates an existing error.
  const securityErrorText = securityError
    ? securityError.kind === 'key'
      ? t(securityError.key)
      : getErrorMessage(securityError.err, securityError.fallback)
    : null;

  async function handleRotateToken() {
    setRotatingToken(true);
    try {
      const res = await api.rotateThirdPartyToken();
      setGeneratedToken(res.token);
      setTokenRevealed(false);
      setSettings((prev) => (prev ? { ...prev, hasThirdPartyToken: true } : prev));
      toast.success(t('settings.toast.tokenGenerated'), {
        description: t('settings.toast.tokenGeneratedDesc'),
      });
    } catch (err) {
      toast.error(t('settings.toast.tokenGenFailed'), {
        description: getErrorMessage(err, 'settings.toast.unableGenerateToken'),
      });
    } finally {
      setRotatingToken(false);
    }
  }

  async function handleCopyToken() {
    if (!generatedToken) return;
    try {
      await navigator.clipboard.writeText(generatedToken);
      toast.success(t('settings.toast.tokenCopied'));
    } catch {
      toast.error(t('settings.toast.clipboardDenied'));
    }
  }

  async function handleQuickTestChannel(ch: ChannelDto) {
    setTestingChannelId(ch.id);
    const channelName = formatChannelLabel(ch.id, ch.label);
    try {
      const res = await api.testChannel(ch.id);
      if (res.ok) {
        toast.success(t('settings.toast.channelTestSent', { channel: channelName }), {
          description: res.responseExcerpt || t('settings.toast.delivered'),
        });
      } else {
        toast.error(t('settings.toast.channelTestFailed', { channel: channelName }), {
          description: describeChannelFailure(res.error || res.responseExcerpt || t('settings.toast.failed')),
        });
      }
    } catch (err) {
      toast.error(t('settings.toast.channelTestError', { channel: channelName }), {
        description: getErrorMessage(err, 'settings.toast.requestFailed'),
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
      toast.success(t('settings.toast.backupExported'));
    } catch (err) {
      toast.error(t('settings.toast.exportFailed'), {
        description: getErrorMessage(err, 'settings.toast.unableExport'),
      });
    } finally {
      setExporting(false);
    }
  }

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || restoring) return;
    const version = ++fileVersion.current;
    e.target.value = '';
    setAllowEmpty(false);
    setRestoreFileName(null);
    setRestorePayload(null);
    if (file.size > 10 * 1024 * 1024) {
      toast.error(t('settings.toast.backupTooLarge'));
      return;
    }
    try {
      const text = await file.text();
      if (version !== fileVersion.current) return;
      const parsed = JSON.parse(text) as unknown;
      setRestorePayload(parsed);
      setRestoreFileName(file.name);
      toast.info(t('settings.toast.fileLoaded', { file: file.name }), {
        description: t('settings.toast.fileLoadedDesc'),
      });
    } catch {
      if (version !== fileVersion.current) return;
      toast.error(t('settings.toast.invalidJson'));
    }
  }

  async function executeRestore() {
    if (!restorePayload || restoring || (emptyReplace && !allowEmpty)) return;
    setRestoring(true);
    try {
      const res = await api.restoreBackup({
        backup: restorePayload,
        mode: restoreMode,
        allowEmpty: emptyReplace && allowEmpty,
      });
      toast.success(t('settings.toast.restored'), {
        description: t('settings.toast.restoredDesc', {
          subscriptions: res.restored.subscriptions,
          payments: res.restored.payments,
          channels: res.restored.channels,
        }),
      });
      setRestorePayload(null);
      setAllowEmpty(false);
      setRestoreFileName(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await Promise.all([loadAll(), onSettingsChanged()]);
    } catch (err) {
      toast.error(t('settings.toast.restoreFailed'), {
        description: getErrorMessage(err, 'settings.toast.unableRestore'),
      });
    } finally {
      setRestoring(false);
    }
  }

  return (
    <>
      <div className="st-page-head">
        <div className="st-page-head__main">
          <h1 className="st-page-head__title">{t('settings.title')}</h1>
          <p className="st-page-head__sub">{t('settings.subtitle')}</p>
        </div>
      </div>

      {loading ? (
        <section className="st-panel">
          <Skeleton shape="line" width="35%" />
          <Skeleton shape="block" height={120} />
          <Skeleton shape="block" height={180} />
        </section>
      ) : !settings && loadError ? (
        <section className="st-panel">
          <div className="st-log-error">
            <div className="st-form-error" role="alert">{loadError}</div>
            <div>
              <Button variant="ghost" size="sm" onClick={() => void loadAll()}>
                {t('session.retry')}
              </Button>
            </div>
          </div>
        </section>
      ) : (
        <div className="st-settings-stack">
          {/* 1. General & Preferences */}
          <form className="st-panel" onSubmit={handleSavePreferences}>
            <div className="st-panel__head st-panel__head--bordered">
              <div>
                <h2 className="st-panel__title">{t('settings.prefs.title')}</h2>
                <p className="st-panel__sub">{t('settings.prefs.sub')}</p>
              </div>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={savingPrefs}
                data-testid="save-preferences"
              >
                {savingPrefs ? t('common.saving') : t('settings.prefs.save')}
              </Button>
            </div>

            <div className="st-form-grid--3">
              <Field as="div">
                <FieldLabel>{t('settings.field.timezone')}</FieldLabel>
                <Select
                  label={t('settings.field.timezone')}
                  options={tzOptions}
                  value={timezone}
                  onValueChange={setTimezone}
                />
              </Field>

              <Field as="div">
                <FieldLabel>{t('settings.field.defaultCurrency')}</FieldLabel>
                <Select
                  label={t('settings.field.defaultCurrency')}
                  options={CURRENCY_OPTIONS}
                  value={defaultCurrency}
                  onValueChange={setDefaultCurrency}
                />
              </Field>

              <Field as="div">
                <FieldLabel>{t('settings.field.digestHour')}</FieldLabel>
                <Select
                  label={t('settings.field.digestHour')}
                  options={digestHourOptions}
                  value={digestHour}
                  onValueChange={setDigestHour}
                />
              </Field>
            </div>

            <FieldHint>{t('settings.prefs.digestHint')}</FieldHint>
          </form>

          {/* 2. Notification Channels (11 channels) */}
          <section className="st-panel">
            <div className="st-panel__head st-panel__head--bordered">
              <div>
                <h2 className="st-panel__title">{t('settings.channels.title')}</h2>
                <p className="st-panel__sub">{t('settings.channels.sub')}</p>
              </div>
              <Badge size="sm" variant={channels.some((c) => c.enabled) ? 'success' : 'default'} dot>
                {t('settings.channels.enabledCount', {
                  enabled: channels.filter((c) => c.enabled).length,
                  total: channels.length,
                })}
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
                          <span>{formatChannelLabel(ch.id, ch.label)}</span>
                          <Badge
                            size="sm"
                            variant={ch.enabled ? 'success' : 'default'}
                            dot={ch.enabled}
                          >
                            {ch.enabled ? t('settings.channel.enabled') : t('settings.channel.off')}
                          </Badge>
                        </div>
                        <div className="st-channel-card__sub tabular">
                          {totalSecrets > 0
                            ? t('settings.channel.secretsSet', {
                                configured: configuredSecrets,
                                total: totalSecrets,
                              })
                            : t('settings.channel.noSecrets')}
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
                        {testingChannelId === ch.id
                          ? t('settings.channel.testing')
                          : t('common.test')}
                      </Button>
                      <Button
                        variant="soft"
                        size="sm"
                        data-testid={`configure-channel-${ch.id}`}
                        onClick={() => {
                          setEditingChannel(ch);
                          setChannelSheetOpen(true);
                        }}
                      >
                        {t('settings.channel.configure')}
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
                <h2 className="st-panel__title">{t('settings.security.title')}</h2>
                <p className="st-panel__sub">
                  {t('settings.security.subBefore')}
                  <span className="mono">POST /api/notify</span>
                  {t('settings.security.subAfter')}
                </p>
              </div>
            </div>

            <form className="st-form-stack" onSubmit={handleSaveSecurity}>
              <div className="st-form-grid--3">
                <Field>
                  <FieldLabel>{t('settings.field.adminUsername')}</FieldLabel>
                  <Input
                    value={adminUsername}
                    onChange={(e) => setAdminUsername(e.target.value)}
                    autoComplete="username"
                  />
                </Field>
                <Field>
                  <FieldLabel>{t('settings.field.currentPassword')}</FieldLabel>
                  <Input
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    autoComplete="current-password"
                    placeholder={t('settings.placeholder.currentPassword')}
                  />
                </Field>
                <Field>
                  <FieldLabel>{t('settings.field.newPassword')}</FieldLabel>
                  <Input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    autoComplete="new-password"
                    placeholder={t('settings.placeholder.newPassword')}
                  />
                </Field>
              </div>
              {newPassword && <PasswordStrength value={newPassword} />}
              {securityErrorText && <FieldError role="alert">{securityErrorText}</FieldError>}

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button type="submit" variant="primary" size="sm" disabled={savingSecurity}>
                  {savingSecurity
                    ? t('settings.security.updating')
                    : t('settings.security.update')}
                </Button>
              </div>
            </form>

            <div className="st-divider" />

            <div className="st-form-stack">
              <div className="st-panel__head">
                <div>
                  <h3 className="st-panel__title">{t('settings.security.tokenTitle')}</h3>
                  <p className="st-panel__sub">
                    {t('settings.security.tokenSubBefore')}
                    <span className="mono">Authorization: Bearer &lt;token&gt;</span>
                    {t('settings.security.tokenSubAfter')}
                  </p>
                </div>
                <div className="st-row-actions">
                  <Badge variant={settings?.hasThirdPartyToken ? 'success' : 'default'} size="sm" dot>
                    {settings?.hasThirdPartyToken
                      ? t('settings.security.tokenActive')
                      : t('settings.security.tokenNotConfigured')}
                  </Badge>
                  <Button
                    variant="soft"
                    size="sm"
                    onClick={() => void handleRotateToken()}
                    disabled={rotatingToken}
                  >
                    {rotatingToken
                      ? t('settings.security.generating')
                      : settings?.hasThirdPartyToken
                        ? t('settings.security.rotateToken')
                        : t('settings.security.generateToken')}
                  </Button>
                </div>
              </div>

              {generatedToken && (
                <SecretReveal
                  revealed={tokenRevealed}
                  onRevealedChange={setTokenRevealed}
                  bleed={40}
                  label={t('settings.security.revealToken')}
                >
                  <div className="st-secret-box">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span className="st-secret-box__label">
                        {t('settings.security.tokenLabel')}
                      </span>
                      <Button variant="soft" size="sm" onClick={() => void handleCopyToken()}>
                        {t('settings.security.copy')}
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
                <h2 className="st-panel__title">{t('settings.backup.title')}</h2>
                <p className="st-panel__sub">{t('settings.backup.sub')}</p>
              </div>
              <Button
                variant="soft"
                size="sm"
                onClick={() => void handleExport()}
                disabled={exporting}
                data-testid="export-backup"
              >
                <KubaiLine icon={Download} size={15} />
                {exporting ? t('settings.backup.exporting') : t('settings.backup.export')}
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
              {t('settings.backup.includeSecrets')}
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
                  <div style={{ fontSize: 13, fontWeight: 600 }}>
                    {t('settings.backup.restoreTitle')}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--fabric-text-dim)', overflowWrap: 'anywhere' }}>
                    {restoreFileName
                      ? t('settings.backup.selectedFile', { file: restoreFileName })
                      : t('settings.backup.restoreHint')}
                  </div>
                </div>
                <Segmented
                  inert={restoring}
                  aria-label={t('settings.backup.modeLabel')}
                  options={[
                    { value: 'merge', label: t('settings.backup.modeMerge') },
                    { value: 'replace', label: t('settings.backup.modeReplace') },
                  ]}
                  value={restoreMode}
                  onValueChange={(v) => {
                    setAllowEmpty(false);
                    setRestoreMode(v as 'merge' | 'replace');
                  }}
                />
              </div>

              {emptyReplace && (
                <label className="st-form-error st-restore-confirm">
                  <Checkbox checked={allowEmpty} onCheckedChange={setAllowEmpty} disabled={restoring} />
                  {t('settings.backup.allowEmpty')}
                </label>
              )}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div className="st-row-actions">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={(e) => void handleFileSelected(e)}
                    style={{ display: 'none' }}
                    aria-label={t('settings.backup.chooseFileLabel')}
                  />
                  <Button
                    variant="soft"
                    size="sm"
                    disabled={restoring}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <KubaiLine icon={Upload} size={15} />
                    {t('settings.backup.chooseFile')}
                  </Button>
                </div>

                {restoreMode === 'replace' ? (
                  <Dialog
                    open={confirmReplaceOpen}
                    onOpenChange={setConfirmReplaceOpen}
                    trigger={
                      <Button
                        variant="danger"
                        size="sm"
                        disabled={!restorePayload || restoring || (emptyReplace && !allowEmpty)}
                      >
                        {restoring
                          ? t('settings.backup.restoring')
                          : t('settings.backup.replaceRestore')}
                      </Button>
                    }
                    title={t('settings.backup.confirmTitle')}
                    description={
                      <>
                        {t('settings.backup.confirmDescBefore')}
                        <b>{restoreFileName}</b>
                        {t('settings.backup.confirmDescAfter')}
                        {restoreCount !== null && t('settings.backup.count', { count: restoreCount })}
                      </>
                    }
                    onClose={(reason) => {
                      if (reason === 'confirm') {
                        void executeRestore();
                      }
                    }}
                  >
                    <Button variant="ghost" data-close="cancel">
                      {t('common.cancel')}
                    </Button>
                    <Button variant="danger" data-close="confirm">
                      {t('settings.backup.replaceConfirm')}
                    </Button>
                  </Dialog>
                ) : (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={!restorePayload || restoring}
                    onClick={() => void executeRestore()}
                  >
                    {restoring ? t('settings.backup.restoring') : t('settings.backup.mergeRestore')}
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
