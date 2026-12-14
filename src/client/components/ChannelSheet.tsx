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
import { Field, FieldError, FieldHint, FieldLabel, Input } from '@/components/fabricui/input';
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
  type: 'text' | 'url' | 'password' | 'select' | 'boolean' | 'textarea';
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
      type: 'text',
      placeholder: 'alerts@yourdomain.com',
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
      type: 'text',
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

export interface ChannelSheetProps {
  channel: ChannelDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
}

export function ChannelSheet({ channel, open, onOpenChange, onSaved }: ChannelSheetProps) {
  const fieldIdBase = React.useId();
  const t = useT();
  const [enabled, setEnabled] = React.useState(false);
  const [config, setConfig] = React.useState<Record<string, unknown>>({});
  const [clearSecrets, setClearSecrets] = React.useState<Set<string>>(new Set());
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!channel || !open) return;
    setEnabled(channel.enabled);
    setConfig({ ...channel.config });
    setClearSecrets(new Set());
    setError(null);
  }, [channel, open]);

  const schema = channel ? CHANNEL_SCHEMAS[channel.id] ?? [] : [];
  const channelName = channel ? formatChannelLabel(channel.id, channel.label) : '';

  function setField(key: string, val: unknown) {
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
    setClearSecrets((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(key);
        setConfig((c) => ({ ...c, [key]: '' }));
      } else {
        next.delete(key);
        if (channel?.hasSecret[key]) {
          setConfig((c) => ({ ...c, [key]: '********' }));
        }
      }
      return next;
    });
  }

  async function handleSave() {
    if (!channel) return;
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
    if (!channel) return;
    setError(null);
    setTesting(true);
    try {
      const res = await api.testChannel(channel.id, { enabled: true, config });
      if (res.ok) {
        toast.success(t('channels.toast.testDelivered', { channel: channelName }), {
          description: res.responseExcerpt || t('channels.test.http2xx'),
        });
      } else {
        const msg = describeChannelFailure(res.error || res.responseExcerpt || t('channels.test.deliveryFailed'));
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
      closeLabel={t('channels.closeLabel')}
      dismissible={!saving}
      onSubmit={() => {
        if (!saving && channel) void handleSave();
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
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={saving || !channel}>
            {saving ? t('common.saving') : t('channels.action.save')}
          </Button>
        </>
      }
    >
      {channel && (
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
              onCheckedChange={setEnabled}
              aria-label={t('channels.enable', { channel: channelName })}
            />
          </SwitchRow>

          {schema.map((field) => {
            const val = config[field.key];
            const hasStored = Boolean(channel.hasSecret[field.key]);
            const isCleared = clearSecrets.has(field.key);
            const fieldLabel = t(field.labelKey);
            const fieldId = `${fieldIdBase}-${field.key}`;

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
                    autoGrow
                    value={typeof val === 'string' ? val : ''}
                    onChange={(e) => setField(field.key, e.target.value)}
                    placeholder={
                      field.placeholderKey ? t(field.placeholderKey) : field.placeholder
                    }
                  />
                </Field>
              );
            }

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
                <Input
                  id={fieldId}
                  type={field.type === 'password' ? 'password' : field.type === 'url' ? 'url' : 'text'}
                  value={typeof val === 'string' ? val : ''}
                  onChange={(e) => setField(field.key, e.target.value)}
                  placeholder={
                    hasStored
                      ? t('channels.placeholder.stored')
                      : field.placeholderKey
                        ? t(field.placeholderKey)
                        : field.placeholder
                  }
                  disabled={isCleared}
                  autoComplete="off"
                />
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
                  <FieldHint>{field.hintKey ? t(field.hintKey) : field.hint}</FieldHint>
                )}
              </Field>
            );
          })}

          {error && <FieldError role="alert">{error}</FieldError>}
        </div>
      )}
    </Modal>
  );
}
