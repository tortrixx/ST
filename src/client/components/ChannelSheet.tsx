import * as React from 'react';
import { api, type ChannelDto } from '@/client/api/client';
import { ChannelIcon } from '@/client/components/ChannelIcon';
import { Modal } from '@/client/components/Modal';
import { useT, type MessageKey } from '@/client/i18n';
import { formatChannelLabel } from '@/client/lib/channel-labels';
import { describeChannelFailure, getErrorMessage } from '@/client/lib/errors';
import type { ChannelId } from '@/domain/types';
import { Badge } from '@/components/fabricui/badge';
import { Button } from '@/components/fabricui/button';
import { Checkbox } from '@/components/fabricui/checkbox';
import { Field, FieldError, FieldHint, FieldLabel, Input, InputGroup, InputGroupInput } from '@/components/fabricui/input';
import { Select } from '@/components/fabricui/select';
import { Switch, SwitchRow } from '@/components/fabricui/switch';
import { Textarea } from '@/components/fabricui/textarea';
import { toast } from '@/components/fabricui/toast';

interface ChannelFieldOption {
  value: string;
  /** A literal label (technical values such as HTTP methods). */
  label?: string;
  /** A translated label, preferred over `label` when present. */
  labelKey?: MessageKey;
}

interface ChannelFieldSpec {
  key: string;
  labelKey: MessageKey;
  type: 'text' | 'email' | 'url' | 'password' | 'select' | 'boolean' | 'textarea';
  /** Technical format example kept verbatim in every language. */
  placeholder?: string;
  placeholderKey?: MessageKey;
  hint?: string;
  hintKey?: MessageKey;
  options?: ChannelFieldOption[];
  secret?: boolean;
}

const CHANNEL_SCHEMAS: Record<ChannelId, ChannelFieldSpec[]> = {
  telegram: [
    {
      key: 'botToken',
      labelKey: 'channels.field.botToken',
      type: 'password',
      secret: true,
      placeholder: '123456:ABC-DEF…',
    },
    { key: 'chatId', labelKey: 'channels.field.chatId', type: 'text', placeholder: '-1001234567890' },
    {
      key: 'topicId',
      labelKey: 'channels.field.topicId',
      type: 'text',
      placeholderKey: 'channels.placeholder.telegramTopic',
    },
  ],
  bark: [
    {
      key: 'serverUrl',
      labelKey: 'channels.field.serverUrl',
      type: 'url',
      placeholder: 'https://api.day.app',
    },
    {
      key: 'deviceKey',
      labelKey: 'channels.field.deviceKey',
      type: 'password',
      secret: true,
      placeholderKey: 'channels.placeholder.barkDeviceKey',
    },
    { key: 'isArchive', labelKey: 'channels.field.isArchive', type: 'boolean' },
  ],
  notifyx: [
    {
      key: 'apiKey',
      labelKey: 'channels.field.apiKey',
      type: 'password',
      secret: true,
      placeholderKey: 'channels.placeholder.notifyxApiKey',
    },
  ],
  webhook: [
    {
      key: 'url',
      labelKey: 'channels.field.url',
      type: 'password',
      secret: true,
      placeholder: 'https://example.com/hook',
    },
    {
      key: 'method',
      labelKey: 'channels.field.method',
      type: 'select',
      options: [{ value: 'POST', label: 'POST' }, { value: 'PUT', label: 'PUT' }],
    },
    {
      key: 'headersJson',
      labelKey: 'channels.field.headersJson',
      type: 'password',
      secret: true,
      placeholder: '{"X-Key":"..."}',
    },
    {
      key: 'template',
      labelKey: 'channels.field.template',
      type: 'textarea',
      placeholder: '{"title":"{{title}}","message":"{{message}}"}',
    },
  ],
  wecom: [
    {
      key: 'webhookUrl',
      labelKey: 'channels.field.webhookUrl',
      type: 'password',
      secret: true,
      placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
    },
    {
      key: 'msgType',
      labelKey: 'channels.field.msgType',
      type: 'select',
      options: [
        { value: 'text', labelKey: 'channels.option.text' },
        { value: 'markdown', labelKey: 'channels.option.markdown' },
      ],
    },
    {
      key: 'atMobiles',
      labelKey: 'channels.field.atMobiles',
      type: 'text',
      placeholder: '13800138000',
    },
    { key: 'atAll', labelKey: 'channels.field.atAll', type: 'boolean' },
  ],
  resend: [
    {
      key: 'apiKey',
      labelKey: 'channels.field.resendApiKey',
      type: 'password',
      secret: true,
      placeholder: 're_...',
    },
    {
      key: 'fromEmail',
      labelKey: 'channels.field.fromEmail',
      type: 'email',
      placeholder: 'alerts@yourdomain.com',
      hintKey: 'channels.hint.resendFromEmail',
    },
    {
      key: 'fromName',
      labelKey: 'channels.field.fromName',
      type: 'text',
      placeholder: 'SubsTracker',
    },
    {
      key: 'toEmail',
      labelKey: 'channels.field.toEmail',
      type: 'email',
      placeholder: 'you@yourdomain.com',
    },
  ],
  gotify: [
    {
      key: 'serverUrl',
      labelKey: 'channels.field.serverUrl',
      type: 'url',
      placeholder: 'https://gotify.example.com',
    },
    {
      key: 'appToken',
      labelKey: 'channels.field.appToken',
      type: 'password',
      secret: true,
      placeholderKey: 'channels.placeholder.gotifyAppToken',
    },
  ],
  serverchan: [
    {
      key: 'sendKey',
      labelKey: 'channels.field.sendKey',
      type: 'password',
      secret: true,
      placeholder: 'SCT...',
    },
  ],
  pushplus: [
    {
      key: 'token',
      labelKey: 'channels.field.pushplusToken',
      type: 'password',
      secret: true,
      placeholder: 'PushPlus Token',
    },
    {
      key: 'topic',
      labelKey: 'channels.field.pushplusTopic',
      type: 'text',
      placeholderKey: 'channels.placeholder.pushplusTopic',
    },
    {
      key: 'channel',
      labelKey: 'channels.field.channelOptional',
      type: 'text',
      placeholder: 'wechat',
    },
  ],
  ntfy: [
    {
      key: 'serverUrl',
      labelKey: 'channels.field.serverUrl',
      type: 'url',
      placeholder: 'https://ntfy.sh',
    },
    {
      key: 'topic',
      labelKey: 'channels.field.ntfyTopic',
      type: 'text',
      placeholder: 'my-substracker-alerts',
    },
    {
      key: 'token',
      labelKey: 'channels.field.accessToken',
      type: 'password',
      secret: true,
      placeholder: 'tk_...',
    },
  ],
  wpush: [
    {
      key: 'apiKey',
      labelKey: 'channels.field.apiKey',
      type: 'password',
      secret: true,
      placeholderKey: 'channels.placeholder.wpushApiKey',
    },
    {
      key: 'channel',
      labelKey: 'channels.field.channelOptional',
      type: 'text',
      placeholder: 'wechat',
    },
    {
      key: 'topicCode',
      labelKey: 'channels.field.topicCode',
      type: 'text',
      placeholderKey: 'channels.placeholder.topicCode',
    },
  ],
};

// API keys are secrets, but they are not account passwords: password managers must not offer to
// save/fill them as site credentials. Masking with CSS on a text input avoids the password-manager
// heuristics entirely; modern Chrome/Safari/Firefox all support -webkit-text-security. Very old
// browsers fall back to a real password input with the new-password hint.
const CAN_MASK_WITH_TEXT_SECURITY =
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('-webkit-text-security', 'disc');

const EYE_ICON = (
  <svg className="icon icon--sm" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);
const EYE_OFF_ICON = (
  <svg className="icon icon--sm" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
    <circle cx="12" cy="12" r="3" />
    <path d="m3 3 18 18" />
  </svg>
);

export interface ChannelSheetProps {
  channel: ChannelDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
}

export function ChannelSheet({ channel, open, onOpenChange, onSaved }: ChannelSheetProps) {
  const fieldIdBase = React.useId();
  const fieldErrorId = `${fieldIdBase}-error`;
  const t = useT();
  const [enabled, setEnabled] = React.useState(false);
  const [config, setConfig] = React.useState<Record<string, unknown>>({});
  const [clearSecrets, setClearSecrets] = React.useState<Set<string>>(new Set());
  const [revealedSecrets, setRevealedSecrets] = React.useState<Set<string>>(new Set());
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const busy = saving || testing;

  React.useEffect(() => {
    if (!channel || !open) return;
    setEnabled(channel.enabled);
    // The API returns the stored-secret sentinel (********) for write-only fields. Do not put
    // that literal value in the input: it cannot be revealed, and showing it as asterisks made
    // the reveal toggle look broken. An empty value already means "keep the stored secret" on
    // save; a stored badge + placeholder explains the state instead.
    const initialConfig: Record<string, unknown> = { ...channel.config };
    for (const key of channel.secretFields) {
      if (initialConfig[key] === '********') initialConfig[key] = '';
    }
    setConfig(initialConfig);
    setClearSecrets(new Set());
    setRevealedSecrets(new Set());
    setError(null);
  }, [channel, open]);

  const schema = channel ? CHANNEL_SCHEMAS[channel.id] ?? [] : [];
  const channelName = channel ? formatChannelLabel(channel.id, channel.label) : '';

  function setField(key: string, val: unknown) {
    setError(null);
    if (val === '') {
      setRevealedSecrets((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
    setConfig((prev) => ({ ...prev, [key]: val }));
    if (clearSecrets.has(key) && typeof val === 'string' && val.trim() !== '') {
      setClearSecrets((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }

  function toggleClearSecret(key: string, checked: boolean) {
    setError(null);
    setClearSecrets((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(key);
        setConfig((c) => ({ ...c, [key]: '' }));
      } else {
        next.delete(key);
      }
      return next;
    });
  }

  function toggleRevealSecret(key: string) {
    setRevealedSecrets((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleSave() {
    if (!channel || busy) return;
    setError(null);
    setSaving(true);
    try {
      await api.updateChannel(channel.id, {
        enabled,
        config,
        clearSecrets: Array.from(clearSecrets),
      });
      toast.success(t('channels.toast.saved', { channel: channelName }));
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      const msg = getErrorMessage(err, 'channels.error.saveFailed');
      setError(msg);
      toast.error(t('channels.toast.saveFailed'), { description: msg });
    } finally {
      setSaving(false);
    }
  }

  async function handleTest() {
    if (!channel || busy) return;
    setError(null);
    setTesting(true);
    try {
      const res = await api.testChannel(channel.id, {
        enabled: true,
        config,
        clearSecrets: Array.from(clearSecrets),
      });
      if (res.ok) {
        toast.success(t('channels.toast.testDelivered', { channel: channelName }), {
          description: res.responseExcerpt || t('channels.test.http2xx'),
        });
      } else {
        // Keep the short adapter error for logs and add the (redacted) upstream detail so localized
        // failure guidance can explain errors such as an unverified Resend sender domain.
        const detail = [res.error, res.responseExcerpt].filter(Boolean).join(' · ');
        const msg = describeChannelFailure(detail || t('channels.test.deliveryFailed'));
        setError(msg);
        toast.error(t('channels.toast.testFailed', { channel: channelName }), { description: msg });
      }
    } catch (err) {
      const msg = getErrorMessage(err, 'channels.error.testFailed');
      setError(msg);
      toast.error(t('channels.toast.testError'), { description: msg });
    } finally {
      setTesting(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={
        channel ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <ChannelIcon id={channel.id} size={18} />
            <span>{t('channels.title.configure', { channel: channelName })}</span>
          </span>
        ) : (
          t('channels.title.fallback')
        )
      }
      description={t('channels.description')}
      size="md"
      testId="channel-dialog"
      formAutoComplete="off"
      closeLabel={t('channels.closeLabel')}
      dismissible={!busy}
      onSubmit={() => {
        if (!busy && channel) void handleSave();
      }}
      footerLeading={<span className="st-modal__hint">{t('channels.footerHint')}</span>}
      footer={
        <>
          <Button
            variant="soft"
            type="button"
            onClick={handleTest}
            disabled={testing || saving || !channel}
          >
            {testing ? t('channels.action.testing') : t('channels.action.sendTest')}
          </Button>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={saving || testing || !channel}>
            {saving ? t('common.saving') : t('channels.action.save')}
          </Button>
        </>
      }
    >
      {channel && (
        <fieldset
          disabled={busy}
          aria-busy={busy}
          style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}
        >
          <div className="st-form-stack">
            <SwitchRow
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '8px 12px',
                borderRadius: 'var(--fabric-cell-radius)',
                background: 'var(--fabric-panel)',
                boxShadow: 'var(--fabric-edge)',
                cursor: 'pointer',
              }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  {t('channels.enable', { channel: channelName })}
                </div>
                <div style={{ fontSize: 12, color: 'var(--fabric-text-dim)' }}>
                  {t('channels.enableDesc')}
                </div>
              </div>
              <Switch
                checked={enabled}
                onCheckedChange={(next) => {
                  setEnabled(next);
                  setError(null);
                }}
                aria-label={t('channels.enable', { channel: channelName })}
              />
            </SwitchRow>

            {schema.map((field) => {
              const val = config[field.key];
              const hasStored = Boolean(channel.hasSecret[field.key]);
              const isCleared = clearSecrets.has(field.key);
              const fieldLabel = t(field.labelKey);
              const fieldId = `${fieldIdBase}-${field.key}`;
              const fieldHintId = `${fieldId}-hint`;
              const describedBy =
                [field.hintKey || field.hint ? fieldHintId : null, error ? fieldErrorId : null]
                  .filter(Boolean)
                  .join(' ') || undefined;

              if (field.type === 'boolean') {
                return (
                  <SwitchRow
                    key={field.key}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '6px 0',
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ fontSize: 13, fontWeight: 500 }}>{fieldLabel}</span>
                    <Switch
                      checked={Boolean(val)}
                      onCheckedChange={(checked) => setField(field.key, checked)}
                      aria-label={fieldLabel}
                    />
                  </SwitchRow>
                );
              }

              if (field.type === 'select' && field.options) {
                return (
                  <Field key={field.key} as="div">
                    <FieldLabel>{fieldLabel}</FieldLabel>
                    <Select
                      label={fieldLabel}
                      aria-describedby={describedBy}
                      options={field.options.map((option) => ({
                        value: option.value,
                        label: option.labelKey ? t(option.labelKey) : option.label ?? option.value,
                      }))}
                      value={String(val ?? field.options[0].value)}
                      onValueChange={(v) => setField(field.key, v)}
                    />
                  </Field>
                );
              }

              if (field.type === 'textarea') {
                return (
                  <Field key={field.key} as="div">
                    <FieldLabel htmlFor={fieldId}>{fieldLabel}</FieldLabel>
                    <Textarea
                      id={fieldId}
                      aria-describedby={describedBy}
                      autoGrow
                      autoComplete="off"
                      data-1p-ignore="true"
                      data-lpignore="true"
                      data-bwignore="true"
                      data-form-type="other"
                      value={typeof val === 'string' ? val : ''}
                      onChange={(e) => setField(field.key, e.target.value)}
                      placeholder={
                        field.placeholderKey ? t(field.placeholderKey) : field.placeholder
                      }
                    />
                  </Field>
                );
              }

              const secretRevealed = field.secret === true && revealedSecrets.has(field.key);
              const inputValue = typeof val === 'string' ? val : '';
              const inputPlaceholder = isCleared
                ? t('channels.badge.willClear')
                : hasStored
                  ? t('channels.placeholder.stored')
                  : field.placeholderKey
                    ? t(field.placeholderKey)
                    : field.placeholder;
              const secretHasNewValue = inputValue.length > 0;
              const secretMasked =
                field.secret === true && CAN_MASK_WITH_TEXT_SECURITY && secretHasNewValue && !secretRevealed;
              const inputType =
                field.type === 'password'
                  ? CAN_MASK_WITH_TEXT_SECURITY
                    ? 'text'
                    : 'password'
                  : field.type === 'url'
                    ? 'url'
                    : field.type === 'email'
                      ? 'email'
                      : 'text';
              const commonInputProps = {
                id: fieldId,
                name: `channel-${channel.id}-${field.key}`,
                value: inputValue,
                onChange: (e: React.ChangeEvent<HTMLInputElement>) => setField(field.key, e.target.value),
                placeholder: inputPlaceholder,
                disabled: isCleared,
                // Key fields/URLs are not site passwords: stop browser and password-manager autofill
                // heuristics from treating this channel form as a login form.
                autoComplete: field.secret && !CAN_MASK_WITH_TEXT_SECURITY ? 'new-password' : 'off',
                autoCapitalize: field.secret ? 'off' : undefined,
                autoCorrect: field.secret ? 'off' : undefined,
                spellCheck: field.secret ? false : undefined,
                'aria-describedby': describedBy,
                'data-1p-ignore': 'true',
                'data-lpignore': 'true',
                'data-bwignore': 'true',
                'data-form-type': 'other',
              } as const;

              return (
                <Field key={field.key} as="div">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <FieldLabel htmlFor={fieldId}>{fieldLabel}</FieldLabel>
                    {field.secret && hasStored && !isCleared && (
                      <Badge size="sm" variant="success">
                        {t('channels.badge.stored')}
                      </Badge>
                    )}
                    {field.secret && isCleared && (
                      <Badge size="sm" variant="danger">
                        {t('channels.badge.willClear')}
                      </Badge>
                    )}
                  </div>
                  {field.secret && CAN_MASK_WITH_TEXT_SECURITY ? (
                    <InputGroup>
                      <InputGroupInput
                        {...commonInputProps}
                        type={inputType}
                        className={secretMasked ? 'st-secret-input--masked' : undefined}
                      />
                      {secretHasNewValue && (
                        <button
                          type="button"
                          className="st-secret-toggle"
                          aria-label={t(secretRevealed ? 'channels.action.hideSecret' : 'channels.action.showSecret')}
                          aria-pressed={secretRevealed}
                          title={t(secretRevealed ? 'channels.action.hideSecret' : 'channels.action.showSecret')}
                          disabled={isCleared || busy}
                          onClick={() => toggleRevealSecret(field.key)}
                        >
                          {secretRevealed ? EYE_OFF_ICON : EYE_ICON}
                        </button>
                      )}
                    </InputGroup>
                  ) : (
                    <Input {...commonInputProps} type={inputType} />
                  )}
                  {field.secret && hasStored && (
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 8,
                        fontSize: 12,
                        color: 'var(--fabric-text-mid)',
                        marginTop: 4,
                        cursor: 'pointer',
                      }}
                    >
                      <Checkbox
                        checked={isCleared}
                        onChange={(e) => toggleClearSecret(field.key, e.target.checked)}
                      />
                      {t('channels.action.clearStored')}
                    </label>
                  )}
                  {(field.hintKey || field.hint) && (
                    <FieldHint id={fieldHintId}>{field.hintKey ? t(field.hintKey) : field.hint}</FieldHint>
                  )}
                </Field>
              );
            })}

            {error && (
              <FieldError role="alert" id={fieldErrorId}>
                {error}
              </FieldError>
            )}
          </div>
        </fieldset>
      )}
    </Modal>
  );
}
