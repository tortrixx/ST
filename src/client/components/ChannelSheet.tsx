import * as React from 'react';
import { api, ApiError, type ChannelDto } from '@/client/api/client';
import { ChannelIcon } from '@/client/components/ChannelIcon';
import type { ChannelId } from '@/domain/types';
import { Badge } from '@/components/fabricui/badge';
import { Button } from '@/components/fabricui/button';
import { Checkbox } from '@/components/fabricui/checkbox';
import { Field, FieldError, FieldHint, FieldLabel, Input } from '@/components/fabricui/input';
import { Select } from '@/components/fabricui/select';
import { Sheet } from '@/components/fabricui/sheet';
import { Switch, SwitchRow } from '@/components/fabricui/switch';
import { Textarea } from '@/components/fabricui/textarea';
import { toast } from '@/components/fabricui/toast';

interface ChannelFieldSpec {
  key: string;
  label: string;
  type: 'text' | 'url' | 'password' | 'select' | 'boolean' | 'textarea';
  placeholder?: string;
  hint?: string;
  options?: { value: string; label: string }[];
  secret?: boolean;
}

const CHANNEL_SCHEMAS: Record<ChannelId, ChannelFieldSpec[]> = {
  telegram: [
    { key: 'botToken', label: 'Bot Token', type: 'password', secret: true, placeholder: '123456:ABC-DEF…' },
    { key: 'chatId', label: 'Chat ID', type: 'text', placeholder: '-1001234567890' },
    { key: 'topicId', label: 'Topic ID (optional)', type: 'text', placeholder: 'Thread message_thread_id' },
  ],
  bark: [
    { key: 'serverUrl', label: 'Server URL', type: 'url', placeholder: 'https://api.day.app' },
    { key: 'deviceKey', label: 'Device Key', type: 'password', secret: true, placeholder: 'Your Bark key' },
    { key: 'isArchive', label: 'Archive notifications', type: 'boolean' },
  ],
  notifyx: [
    { key: 'apiKey', label: 'API Key', type: 'password', secret: true, placeholder: 'NotifyX API Key' },
  ],
  webhook: [
    { key: 'url', label: 'Webhook URL', type: 'password', secret: true, placeholder: 'https://example.com/hook' },
    {
      key: 'method',
      label: 'HTTP Method',
      type: 'select',
      options: [
        { value: 'POST', label: 'POST' },
        { value: 'PUT', label: 'PUT' },
      ],
    },
    { key: 'headersJson', label: 'Custom Headers JSON (optional)', type: 'password', secret: true, placeholder: '{"X-Key":"..."}' },
    { key: 'template', label: 'Body Template (optional)', type: 'textarea', placeholder: '{"title":"{{title}}","message":"{{message}}"}' },
  ],
  wecom: [
    { key: 'webhookUrl', label: 'WeCom Webhook URL', type: 'password', secret: true, placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...' },
    {
      key: 'msgType',
      label: 'Message Type',
      type: 'select',
      options: [
        { value: 'text', label: 'Text' },
        { value: 'markdown', label: 'Markdown' },
      ],
    },
    { key: 'atMobiles', label: 'Mention Mobiles (comma-separated)', type: 'text', placeholder: '13800138000' },
    { key: 'atAll', label: 'Mention @all', type: 'boolean' },
  ],
  resend: [
    { key: 'apiKey', label: 'Resend API Key', type: 'password', secret: true, placeholder: 're_...' },
    { key: 'fromEmail', label: 'From Email', type: 'text', placeholder: 'alerts@yourdomain.com' },
    { key: 'fromName', label: 'From Name (optional)', type: 'text', placeholder: 'SubsTracker' },
    { key: 'toEmail', label: 'To Email', type: 'text', placeholder: 'you@yourdomain.com' },
  ],
  gotify: [
    { key: 'serverUrl', label: 'Server URL', type: 'url', placeholder: 'https://gotify.example.com' },
    { key: 'appToken', label: 'App Token', type: 'password', secret: true, placeholder: 'Gotify App Token' },
  ],
  serverchan: [
    { key: 'sendKey', label: 'SendKey', type: 'password', secret: true, placeholder: 'SCT...' },
  ],
  pushplus: [
    { key: 'token', label: 'Token', type: 'password', secret: true, placeholder: 'PushPlus Token' },
    { key: 'topic', label: 'Topic (optional)', type: 'text', placeholder: 'Group code' },
    { key: 'channel', label: 'Channel (optional)', type: 'text', placeholder: 'wechat' },
  ],
  ntfy: [
    { key: 'serverUrl', label: 'Server URL', type: 'url', placeholder: 'https://ntfy.sh' },
    { key: 'topic', label: 'Topic', type: 'text', placeholder: 'my-substracker-alerts' },
    { key: 'token', label: 'Access Token (optional)', type: 'password', secret: true, placeholder: 'tk_...' },
  ],
  wpush: [
    { key: 'apiKey', label: 'API Key', type: 'password', secret: true, placeholder: 'WPush API Key' },
    { key: 'channel', label: 'Channel (optional)', type: 'text', placeholder: 'wechat' },
    { key: 'topicCode', label: 'Topic Code (optional)', type: 'text', placeholder: 'Topic code' },
  ],
};

export interface ChannelSheetProps {
  channel: ChannelDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
}

export function ChannelSheet({ channel, open, onOpenChange, onSaved }: ChannelSheetProps) {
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
      toast.success(`${channel.label} saved`);
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Failed to save channel';
      setError(msg);
      toast.error('Channel save failed', { description: msg });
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
        toast.success(`${channel.label} test delivered`, {
          description: res.responseExcerpt || 'HTTP 2xx received',
        });
      } else {
        const msg = res.error || res.responseExcerpt || 'Delivery failed';
        setError(msg);
        toast.error(`${channel.label} test failed`, { description: msg });
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Test request failed';
      setError(msg);
      toast.error('Channel test error', { description: msg });
    } finally {
      setTesting(false);
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      onFormSubmit={() => {
        if (!saving && channel) void handleSave();
      }}
      trigger={<span style={{ display: 'none' }} aria-hidden="true" />}
      title={
        channel ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <ChannelIcon id={channel.id} size={18} />
            <span>Configure {channel.label}</span>
          </span>
        ) : (
          'Channel'
        )
      }
      description="Secrets are write-only; existing keys remain untouched unless edited or explicitly cleared."
      footer={
        <>
          <Button variant="soft" type="button" onClick={handleTest} disabled={testing || saving || !channel}>
            {testing ? 'Testing…' : 'Send test'}
          </Button>
          <Button variant="ghost" data-close="cancel" disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={saving || !channel}>
            {saving ? 'Saving…' : 'Save channel'}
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
              <div style={{ fontSize: 13, fontWeight: 600 }}>Enable {channel.label}</div>
              <div style={{ fontSize: 12, color: 'var(--fabric-text-dim)' }}>
                Include this channel in scheduled and test notifications.
              </div>
            </div>
            <Switch checked={enabled} onCheckedChange={setEnabled} />
          </SwitchRow>

          {schema.map((field) => {
            const val = config[field.key];
            const hasStored = Boolean(channel.hasSecret[field.key]);
            const isCleared = clearSecrets.has(field.key);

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
                  <span style={{ fontSize: 13, fontWeight: 500 }}>{field.label}</span>
                  <Switch
                    checked={Boolean(val)}
                    onCheckedChange={(checked) => setField(field.key, checked)}
                  />
                </SwitchRow>
              );
            }

            if (field.type === 'select' && field.options) {
              return (
                <Field key={field.key} as="div">
                  <FieldLabel>{field.label}</FieldLabel>
                  <Select
                    label={field.label}
                    options={field.options}
                    value={String(val ?? field.options[0].value)}
                    onValueChange={(v) => setField(field.key, v)}
                  />
                </Field>
              );
            }

            if (field.type === 'textarea') {
              return (
                <Field key={field.key} as="div">
                  <FieldLabel>{field.label}</FieldLabel>
                  <Textarea
                    autoGrow
                    value={typeof val === 'string' ? val : ''}
                    onChange={(e) => setField(field.key, e.target.value)}
                    placeholder={field.placeholder}
                  />
                </Field>
              );
            }

            return (
              <Field key={field.key} as="div">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <FieldLabel>{field.label}</FieldLabel>
                  {field.secret && hasStored && !isCleared && (
                    <Badge size="sm" variant="success">Stored</Badge>
                  )}
                  {field.secret && isCleared && (
                    <Badge size="sm" variant="danger">Will clear</Badge>
                  )}
                </div>
                <Input
                  type={field.type === 'password' ? 'password' : field.type === 'url' ? 'url' : 'text'}
                  value={typeof val === 'string' ? val : ''}
                  onChange={(e) => setField(field.key, e.target.value)}
                  placeholder={hasStored ? '******** (stored)' : field.placeholder}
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
                    Clear stored secret on save
                  </label>
                )}
                {field.hint && <FieldHint>{field.hint}</FieldHint>}
              </Field>
            );
          })}

          {error && <FieldError role="alert">{error}</FieldError>}
        </div>
      )}
    </Sheet>
  );
}
