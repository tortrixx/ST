import * as React from 'react';
import { api, ApiError, type SubscriptionDto } from '@/client/api/client';
import {
  CURRENCY_OPTIONS,
  DEFAULT_CATEGORIES,
  formatIsoShort,
  formatMoney,
  localDateToYmd,
  todayLocalYmd,
  ymdToLocalDate,
} from '@/client/lib/format';
import { presetToSchedule, scheduleToPreset } from '@/domain/billing';
import { solarToLunar } from '@/domain/lunar';
import {
  DEFAULT_REMINDER_OFFSETS,
  MAX_REMINDER_OFFSETS,
  MAX_REMINDER_OFFSET_DAYS,
} from '@/domain/reminders';
import type {
  CalendarType,
  CyclePreset,
  IntervalUnit,
  PaymentRecord,
  RenewalPolicy,
  SubscriptionStatus,
  YmdString,
} from '@/domain/types';
import { Accordion, AccordionItem } from '@/components/fabricui/accordion';
import { Badge } from '@/components/fabricui/badge';
import { Button } from '@/components/fabricui/button';
import { Combobox, type ComboboxOption } from '@/components/fabricui/combobox';
import { DatePicker } from '@/components/fabricui/date-picker';
import { HoldButton } from '@/components/fabricui/hold-to-delete';
import { Field, FieldError, FieldHint, FieldLabel, Input } from '@/components/fabricui/input';
import { Select } from '@/components/fabricui/select';
import { Sheet } from '@/components/fabricui/sheet';
import { Skeleton } from '@/components/fabricui/skeleton';
import { Switch, SwitchRow } from '@/components/fabricui/switch';
import { Segmented } from '@/components/fabricui/tabs';
import { FieldCount, FieldFoot, Textarea } from '@/components/fabricui/textarea';
import { toast } from '@/components/fabricui/toast';

const QUICK_OFFSET_CHIPS = [7, 3, 1, 0] as const;

export interface SubscriptionSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  subscriptionId: string | null;
  defaultCurrency: string;
  defaultToday?: YmdString;
  existingCategories: string[];
  onSaved: () => Promise<void> | void;
}

export function SubscriptionSheet({
  open,
  onOpenChange,
  subscriptionId,
  defaultCurrency,
  defaultToday,
  existingCategories,
  onSaved,
}: SubscriptionSheetProps) {
  const isNew = subscriptionId === null;

  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [acting, setActing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Core 7 visible fields
  const [name, setName] = React.useState('');
  const [amountStr, setAmountStr] = React.useState('');
  const [currency, setCurrency] = React.useState(defaultCurrency || 'CNY');
  const [cyclePreset, setCyclePreset] = React.useState<CyclePreset>('monthly');
  const [intervalValue, setIntervalValue] = React.useState(1);
  const [intervalUnit, setIntervalUnit] = React.useState<IntervalUnit>('month');
  const [nextBillingDate, setNextBillingDate] = React.useState<YmdString>(
    defaultToday || todayLocalYmd(),
  );
  const [renewalPolicy, setRenewalPolicy] = React.useState<RenewalPolicy>('manual_renew');
  const [reminderOffsets, setReminderOffsets] = React.useState<number[]>([...DEFAULT_REMINDER_OFFSETS]);
  const [customOffsetStr, setCustomOffsetStr] = React.useState('');
  const [category, setCategory] = React.useState('');

  // Status + advanced fields
  const [status, setStatus] = React.useState<SubscriptionStatus>('active');
  const [calendarType, setCalendarType] = React.useState<CalendarType>('solar');
  const [endOfMonth, setEndOfMonth] = React.useState(false);
  const [overdueRepeatStr, setOverdueRepeatStr] = React.useState('');
  const [startDate, setStartDate] = React.useState<YmdString | null>(null);
  const [notes, setNotes] = React.useState('');

  // Loaded edit metadata + payment history
  const [loadedSub, setLoadedSub] = React.useState<SubscriptionDto | null>(null);
  const [payments, setPayments] = React.useState<PaymentRecord[]>([]);

  const notesCountId = React.useId();

  const categoryOptions = React.useMemo<ComboboxOption[]>(() => {
    const set = new Set<string>([...DEFAULT_CATEGORIES, ...existingCategories]);
    if (category.trim()) set.add(category.trim());
    return Array.from(set)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b))
      .map((c) => ({ value: c, label: c }));
  }, [existingCategories, category]);

  const resetForNew = React.useCallback(() => {
    setError(null);
    setLoadedSub(null);
    setPayments([]);
    setName('');
    setAmountStr('');
    setCurrency(defaultCurrency || 'CNY');
    setCyclePreset('monthly');
    setIntervalValue(1);
    setIntervalUnit('month');
    setNextBillingDate(defaultToday || todayLocalYmd());
    setRenewalPolicy('manual_renew');
    setReminderOffsets([...DEFAULT_REMINDER_OFFSETS]);
    setCustomOffsetStr('');
    setCategory('');
    setStatus('active');
    setCalendarType('solar');
    setEndOfMonth(false);
    setOverdueRepeatStr('');
    setStartDate(null);
    setNotes('');
  }, [defaultCurrency, defaultToday]);

  const hydrateFromSub = React.useCallback((sub: SubscriptionDto, paymentRows: PaymentRecord[]) => {
    setLoadedSub(sub);
    setPayments(paymentRows);
    setName(sub.name);
    setAmountStr(sub.amount === null ? '' : String(sub.amount));
    setCurrency(sub.currency);
    setCyclePreset(scheduleToPreset(sub.intervalValue, sub.intervalUnit));
    setIntervalValue(sub.intervalValue);
    setIntervalUnit(sub.intervalUnit);
    setNextBillingDate(sub.nextBillingDate);
    setRenewalPolicy(sub.renewalPolicy);
    setReminderOffsets([...sub.reminderOffsetsDays]);
    setCustomOffsetStr('');
    setCategory(sub.category || '');
    setStatus(sub.status);
    setCalendarType(sub.calendarType);
    setEndOfMonth(sub.endOfMonth);
    setOverdueRepeatStr(sub.overdueRepeatHours === null ? '' : String(sub.overdueRepeatHours));
    setStartDate(sub.startDate);
    setNotes(sub.notes || '');
  }, []);

  React.useEffect(() => {
    if (!open) return;
    if (subscriptionId === null) {
      resetForNew();
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getSubscription(subscriptionId)
      .then((res) => {
        if (cancelled) return;
        hydrateFromSub(res.subscription, res.payments);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : 'Failed to load subscription');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, subscriptionId, resetForNew, hydrateFromSub]);

  function handlePresetChange(val: string) {
    const p = val as CyclePreset;
    setCyclePreset(p);
    if (p !== 'custom') {
      const sched = presetToSchedule(p);
      setIntervalValue(sched.intervalValue);
      setIntervalUnit(sched.intervalUnit);
      if (sched.intervalUnit !== 'month') {
        setEndOfMonth(false);
      }
    }
  }

  function toggleOffsetChip(days: number) {
    setReminderOffsets((prev) => {
      if (prev.includes(days)) {
        return prev.filter((d) => d !== days);
      }
      if (prev.length >= MAX_REMINDER_OFFSETS) {
        toast.error(`Maximum ${MAX_REMINDER_OFFSETS} reminder offsets allowed`);
        return prev;
      }
      return [...prev, days].sort((a, b) => b - a);
    });
  }

  function handleAddCustomOffset() {
    const n = Number(customOffsetStr.trim());
    if (!Number.isInteger(n) || n < 0 || n > MAX_REMINDER_OFFSET_DAYS) {
      toast.error(`Offset must be an integer between 0 and ${MAX_REMINDER_OFFSET_DAYS}`);
      return;
    }
    if (reminderOffsets.includes(n)) {
      setCustomOffsetStr('');
      return;
    }
    if (reminderOffsets.length >= MAX_REMINDER_OFFSETS) {
      toast.error(`Maximum ${MAX_REMINDER_OFFSETS} reminder offsets allowed`);
      return;
    }
    setReminderOffsets((prev) => [...prev, n].sort((a, b) => b - a));
    setCustomOffsetStr('');
  }

  const lunarPreview = React.useMemo(() => {
    if (calendarType !== 'lunar') return null;
    try {
      return solarToLunar(nextBillingDate)?.fullStr ?? null;
    } catch {
      return null;
    }
  }, [calendarType, nextBillingDate]);

  async function handleSave() {
    setError(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Subscription name is required.');
      return;
    }

    let amount: number | null = null;
    if (amountStr.trim() !== '') {
      const parsed = Number(amountStr.trim());
      if (!Number.isFinite(parsed) || parsed < 0) {
        setError('Amount must be a non-negative number or blank.');
        return;
      }
      amount = parsed;
    }

    if (!Number.isInteger(intervalValue) || intervalValue < 1 || intervalValue > 1000) {
      setError('Billing interval must be an integer between 1 and 1000.');
      return;
    }

    let overdueRepeatHours: number | null = null;
    if (overdueRepeatStr.trim() !== '') {
      const parsed = Number(overdueRepeatStr.trim());
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 168) {
        setError('Overdue repeat hours must be an integer between 1 and 168.');
        return;
      }
      overdueRepeatHours = parsed;
    }

    const payload = {
      name: trimmedName,
      category: category.trim(),
      status,
      renewalPolicy,
      calendarType,
      intervalValue,
      intervalUnit,
      endOfMonth: calendarType === 'solar' && intervalUnit === 'month' ? endOfMonth : false,
      startDate,
      nextBillingDate,
      amount,
      currency,
      reminderOffsetsDays: reminderOffsets,
      overdueRepeatHours,
      notes,
    };

    setSaving(true);
    try {
      if (isNew) {
        await api.createSubscription(payload);
        toast.success('Subscription created', { description: trimmedName });
      } else {
        await api.updateSubscription(subscriptionId, payload);
        toast.success('Subscription updated', { description: trimmedName });
      }
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Failed to save subscription';
      setError(msg);
      toast.error('Save failed', { description: msg });
    } finally {
      setSaving(false);
    }
  }

  async function handleQuickRenew() {
    if (!subscriptionId) return;
    setActing(true);
    try {
      const res = await api.renewSubscription(subscriptionId, {});
      toast.success('Renewed 1 cycle', {
        description: `Next due: ${res.subscription.nextBillingDate}`,
      });
      const detail = await api.getSubscription(subscriptionId);
      hydrateFromSub(detail.subscription, detail.payments);
      await onSaved();
    } catch (err) {
      toast.error('Renew failed', {
        description: err instanceof ApiError ? err.message : 'Unable to renew',
      });
    } finally {
      setActing(false);
    }
  }

  async function handleAcknowledge() {
    if (!subscriptionId) return;
    setActing(true);
    try {
      await api.acknowledgeOverdue(subscriptionId);
      toast.info('Overdue repeat alerts paused for this cycle');
      const detail = await api.getSubscription(subscriptionId);
      hydrateFromSub(detail.subscription, detail.payments);
      await onSaved();
    } catch (err) {
      toast.error('Action failed', {
        description: err instanceof ApiError ? err.message : 'Unable to acknowledge',
      });
    } finally {
      setActing(false);
    }
  }

  async function handleTestNotify() {
    if (!subscriptionId) return;
    setActing(true);
    try {
      const res = await api.testSubscriptionNotify(subscriptionId);
      const sent = res.results.filter((r) => r.status === 'sent').length;
      if (res.ok) {
        toast.success('Test notification sent', {
          description: `${sent} channel(s) delivered`,
        });
      } else {
        toast.error('Test notification had failures', {
          description: res.results.map((r) => `${r.channelId}: ${r.error || r.status}`).join(', '),
        });
      }
    } catch (err) {
      toast.error('Test failed', {
        description: err instanceof ApiError ? err.message : 'Failed to send test',
      });
    } finally {
      setActing(false);
    }
  }

  async function handleDeletePayment(paymentId: string) {
    if (!subscriptionId) return;
    try {
      await api.deletePayment(subscriptionId, paymentId);
      setPayments((prev) => prev.filter((p) => p.id !== paymentId));
      toast.info('Payment record removed', {
        description: 'Next billing date was kept unchanged.',
      });
      await onSaved();
    } catch (err) {
      toast.error('Delete failed', {
        description: err instanceof ApiError ? err.message : 'Unable to delete payment',
      });
    }
  }

  async function handleDeleteSubscription() {
    if (!subscriptionId) return;
    try {
      await api.deleteSubscription(subscriptionId);
      toast.success('Subscription deleted');
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error('Delete failed', {
        description: err instanceof ApiError ? err.message : 'Unable to delete subscription',
      });
    }
  }

  const customExtraOffsets = reminderOffsets.filter(
    (d) => !(QUICK_OFFSET_CHIPS as readonly number[]).includes(d),
  );

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      onFormSubmit={() => {
        if (!saving && !loading) void handleSave();
      }}
      trigger={<span style={{ display: 'none' }} aria-hidden="true" />}
      title={isNew ? 'New subscription' : loadedSub ? loadedSub.name : 'Subscription'}
      description={
        isNew
          ? 'Track billing cycle, renewal policy, and reminder schedule.'
          : loadedSub
            ? `Due ${loadedSub.nextBillingDate}${loadedSub.nextReminderDate ? ` · Next alert ${loadedSub.nextReminderDate}` : ''}`
            : 'Loading details…'
      }
      footer={
        <>
          <Button variant="ghost" data-close="cancel" disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={saving || loading}>
            {saving ? 'Saving…' : isNew ? 'Create subscription' : 'Save changes'}
          </Button>
        </>
      }
    >
      {loading ? (
        <div className="st-form-stack">
          <Skeleton shape="line" width="45%" />
          <Skeleton shape="block" height={36} />
          <Skeleton shape="line" width="60%" />
          <Skeleton shape="block" height={36} />
          <Skeleton shape="block" height={96} />
        </div>
      ) : (
        <div className="st-form-stack">
          {!isNew && loadedSub && (
            <div className="st-row-actions" style={{ flexWrap: 'wrap' }}>
              <Button
                variant="primary"
                size="sm"
                onClick={handleQuickRenew}
                disabled={acting || loadedSub.status !== 'active'}
              >
                Renew 1 cycle
              </Button>
              <Button variant="soft" size="sm" onClick={handleTestNotify} disabled={acting}>
                Test notify
              </Button>
              {loadedSub.daysRemaining < 0 && !loadedSub.overdueAcknowledgedAt && (
                <Button variant="ghost" size="sm" onClick={handleAcknowledge} disabled={acting}>
                  Acknowledge overdue
                </Button>
              )}
            </div>
          )}

          {!isNew && (
            <Field as="div">
              <FieldLabel>Status</FieldLabel>
              <Segmented
                options={[
                  { value: 'active', label: 'Active' },
                  { value: 'paused', label: 'Paused' },
                  { value: 'canceled', label: 'Canceled' },
                ]}
                value={status}
                onValueChange={(v) => setStatus(v as SubscriptionStatus)}
              />
            </Field>
          )}

          {/* 1. Name */}
          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Cloudflare Pro, iCloud+, Linear"
              required
            />
          </Field>

          {/* 2. Amount + Currency */}
          <div className="st-form-grid">
            <Field>
              <FieldLabel>Amount</FieldLabel>
              <Input
                type="number"
                step="0.01"
                min="0"
                className="tabular"
                value={amountStr}
                onChange={(e) => setAmountStr(e.target.value)}
                placeholder="Optional"
              />
            </Field>

            <Field as="div">
              <FieldLabel>Currency</FieldLabel>
              <Select
                label="Currency"
                options={CURRENCY_OPTIONS}
                value={currency}
                onValueChange={setCurrency}
              />
            </Field>
          </div>

          {/* 3. Cycle preset + conditional custom interval */}
          <Field as="div">
            <FieldLabel>Billing cycle</FieldLabel>
            <Segmented
              options={[
                { value: 'weekly', label: 'Weekly' },
                { value: 'monthly', label: 'Monthly' },
                { value: 'quarterly', label: 'Quarterly' },
                { value: 'yearly', label: 'Yearly' },
                { value: 'custom', label: 'Custom' },
              ]}
              value={cyclePreset}
              onValueChange={handlePresetChange}
            />
            {cyclePreset === 'custom' && (
              <div className="st-form-grid" style={{ marginTop: 8 }}>
                <Field>
                  <FieldLabel>Every</FieldLabel>
                  <Input
                    type="number"
                    min={1}
                    max={1000}
                    className="tabular"
                    value={intervalValue}
                    onChange={(e) =>
                      setIntervalValue(Math.max(1, Math.min(1000, Number(e.target.value) || 1)))
                    }
                  />
                </Field>
                <Field as="div">
                  <FieldLabel>Unit</FieldLabel>
                  <Select
                    label="Interval unit"
                    options={[
                      { value: 'day', label: 'Days' },
                      { value: 'month', label: 'Months' },
                      { value: 'year', label: 'Years' },
                    ]}
                    value={intervalUnit}
                    onValueChange={(v) => {
                      const unit = v as IntervalUnit;
                      setIntervalUnit(unit);
                      if (unit !== 'month') setEndOfMonth(false);
                    }}
                  />
                </Field>
              </div>
            )}
          </Field>

          {/* 4. Next billing date */}
          <Field as="div">
            <FieldLabel>Next billing date</FieldLabel>
            <DatePicker
              value={ymdToLocalDate(nextBillingDate)}
              onValueChange={(d) => setNextBillingDate(localDateToYmd(d))}
            />
            {lunarPreview && <FieldHint>Lunar calendar: {lunarPreview}</FieldHint>}
          </Field>

          {/* 5. Renewal policy */}
          <Field as="div">
            <FieldLabel>Renewal policy</FieldLabel>
            <Segmented
              options={[
                { value: 'manual_renew', label: 'Manual' },
                { value: 'auto_advance', label: 'Auto-advance' },
                { value: 'reset_on_pay', label: 'Reset on pay' },
              ]}
              value={renewalPolicy}
              onValueChange={(v) => setRenewalPolicy(v as RenewalPolicy)}
            />
            <FieldHint>
              {renewalPolicy === 'auto_advance'
                ? 'Automatically advances & records payment the day after expiry.'
                : renewalPolicy === 'reset_on_pay'
                  ? 'Manual renew starts next cycle from the actual payment date.'
                  : 'Manual renew keeps fixed anchor from max(due date, paid date).'}
            </FieldHint>
          </Field>

          {/* 6. Reminder offsets chips */}
          <Field as="div">
            <FieldLabel>Reminder offsets (days before due)</FieldLabel>
            <div className="st-chip-row">
              {QUICK_OFFSET_CHIPS.map((d) => {
                const active = reminderOffsets.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    className="st-chip"
                    aria-pressed={active}
                    onClick={() => toggleOffsetChip(d)}
                  >
                    {d === 0 ? 'Due day (0d)' : `${d}d`}
                  </button>
                );
              })}
              {customExtraOffsets.map((d) => (
                <button
                  key={d}
                  type="button"
                  className="st-chip"
                  aria-pressed="true"
                  onClick={() => toggleOffsetChip(d)}
                  title="Click to remove"
                >
                  {d}d ×
                </button>
              ))}
              <button
                type="button"
                className="st-chip"
                aria-pressed={reminderOffsets.length === 0}
                onClick={() => setReminderOffsets([])}
              >
                Mute
              </button>
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <Input
                type="number"
                min={0}
                max={MAX_REMINDER_OFFSET_DAYS}
                style={{ flex: 1, minWidth: 0 }}
                placeholder="Custom days (e.g. 14)"
                value={customOffsetStr}
                onChange={(e) => setCustomOffsetStr(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddCustomOffset();
                  }
                }}
              />
              <Button variant="soft" size="md" onClick={handleAddCustomOffset}>
                Add
              </Button>
            </div>
          </Field>

          {/* 7. Category Combobox */}
          <Field as="div">
            <FieldLabel>Category</FieldLabel>
            <Combobox
              options={categoryOptions}
              label="Category"
              placeholder="Select or type a category…"
              value={category || null}
              onValueChange={(val) => setCategory(val)}
              create={{
                label: (q) => `Create ${q}`,
                make: (q) => ({ value: q, label: q }),
              }}
            />
          </Field>

          {/* Collapsible Advanced Options */}
          <Accordion key={`${open ? 'open' : 'closed'}-${subscriptionId ?? 'new'}`} defaultValue={-1}>
            <AccordionItem title="Advanced schedule & notes">
              <div className="st-form-stack" style={{ paddingTop: 4 }}>
                <Field as="div">
                  <FieldLabel>Calendar type</FieldLabel>
                  <Segmented
                    options={[
                      { value: 'solar', label: 'Solar (Gregorian)' },
                      { value: 'lunar', label: 'Lunar (1900–2100)' },
                    ]}
                    value={calendarType}
                    onValueChange={(v) => {
                      const ct = v as CalendarType;
                      setCalendarType(ct);
                      if (ct === 'lunar') setEndOfMonth(false);
                    }}
                  />
                </Field>

                {calendarType === 'solar' && intervalUnit === 'month' && (
                  <SwitchRow
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '8px 0',
                      cursor: 'pointer',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 500 }}>Pin to end of month</div>
                      <div style={{ fontSize: 12, color: 'var(--fabric-text-dim)' }}>
                        Always land on the last calendar day of each target month.
                      </div>
                    </div>
                    <Switch checked={endOfMonth} onCheckedChange={setEndOfMonth} />
                  </SwitchRow>
                )}

                <Field>
                  <FieldLabel>Overdue repeat interval (hours)</FieldLabel>
                  <Input
                    type="number"
                    min={1}
                    max={168}
                    className="tabular"
                    placeholder="Off (leave blank) · 1–168"
                    value={overdueRepeatStr}
                    onChange={(e) => setOverdueRepeatStr(e.target.value)}
                  />
                  <FieldHint>
                    Runs hourly outside the daily digest hour while overdue and unacknowledged.
                  </FieldHint>
                </Field>

                <Field as="div">
                  <FieldLabel>Start date (optional)</FieldLabel>
                  <DatePicker
                    value={ymdToLocalDate(startDate)}
                    onValueChange={(d) => setStartDate(localDateToYmd(d))}
                    placeholder="Not set"
                  />
                </Field>

                <Field as="div">
                  <FieldLabel>Notes</FieldLabel>
                  <Textarea
                    autoGrow
                    max={500}
                    aria-describedby={notesCountId}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Account email, seat details, cancellation link…"
                  />
                  <FieldFoot>
                    <FieldHint>Stored privately in your D1 database.</FieldHint>
                    <FieldCount id={notesCountId} />
                  </FieldFoot>
                </Field>
              </div>
            </AccordionItem>
          </Accordion>

          {/* Payment History (when editing) */}
          {!isNew && (
            <div className="st-form-stack" style={{ marginTop: 4 }}>
              <div className="st-divider" />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>Payment history</span>
                <Badge size="sm">{payments.length}</Badge>
              </div>
              {payments.length === 0 ? (
                <p style={{ margin: 0, fontSize: 12.5, color: 'var(--fabric-text-dim)' }}>
                  No payments recorded yet.
                </p>
              ) : (
                <div className="st-list">
                  {payments.map((p) => (
                    <div key={p.id} className="st-list__row" style={{ padding: '8px 0' }}>
                      <div className="st-list__main">
                        <div className="st-list__title tabular">
                          <span>{formatMoney(p.amount, p.currency)}</span>
                          <Badge size="sm">{p.kind}</Badge>
                        </div>
                        <div className="st-list__meta">
                          {p.periodStart} → {p.periodEnd} · Paid {formatIsoShort(p.paidAt)}
                          {p.note ? ` · ${p.note}` : ''}
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleDeletePayment(p.id)}
                        title="Remove payment record (keeps billing date)"
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Danger Zone */}
          {!isNew && (
            <div className="st-danger-box">
              <div className="st-danger-box__text">
                <strong>Delete subscription</strong>
                Removes the subscription and its payment history permanently.
              </div>
              <HoldButton
                label="Hold to delete"
                doneLabel="Deleted"
                onConfirm={handleDeleteSubscription}
              />
            </div>
          )}

          {error && <FieldError role="alert">{error}</FieldError>}
        </div>
      )}
    </Sheet>
  );
}
