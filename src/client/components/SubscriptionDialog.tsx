import { expiryState } from '@/domain/expiry';
import * as React from 'react';
import { api, type SubscriptionDto } from '@/client/api/client';
import { Modal } from '@/client/components/Modal';
import { describeChannelFailure, getErrorMessage } from '@/client/lib/errors';
import { formatChannelLabel } from '@/client/lib/channel-labels';
import {
  CURRENCY_OPTIONS,
  DEFAULT_CATEGORIES,
  formatCategoryLabel,
  formatDateShort,
  formatDaysRemaining,
  formatIsoShort,
  formatMoney,
  formatPaymentKind,
  localDateToYmd,
  todayLocalYmd,
  ymdToLocalDate,
} from '@/client/lib/format';
import { useLocale, useT } from '@/client/i18n';
import { presetToSchedule, scheduleToPreset } from '@/domain/billing';
import { diffCalendarDays } from '@/domain/time';
import { deriveNextReminderDate } from '@/domain/reminders';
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
import { Skeleton } from '@/components/fabricui/skeleton';
import { Switch, SwitchRow } from '@/components/fabricui/switch';
import { Segmented } from '@/components/fabricui/tabs';
import { FieldCount, FieldFoot, Textarea } from '@/components/fabricui/textarea';
import { toast } from '@/components/fabricui/toast';

const QUICK_OFFSET_CHIPS = [7, 3, 1, 0] as const;

type ErrorField = 'name' | 'amount' | 'category' | 'interval' | 'overdue' | 'notes';
type FieldErrors = Partial<Record<ErrorField, string>>;

export interface SubscriptionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  subscriptionId: string | null;
  defaultCurrency: string;
  defaultToday?: YmdString;
  defaultTimezone?: string;
  existingCategories: string[];
  onSaved: () => Promise<void> | void;
}

function hasErrors(errors: FieldErrors): boolean {
  return Object.values(errors).some(Boolean);
}

export function SubscriptionDialog({
  open,
  onOpenChange,
  subscriptionId,
  defaultCurrency,
  defaultToday,
  defaultTimezone,
  existingCategories,
  onSaved,
}: SubscriptionDialogProps) {
  const t = useT();
  const locale = useLocale();
  const isNew = subscriptionId === null;
  const today = defaultToday || todayLocalYmd();
  const nameRef = React.useRef<HTMLInputElement>(null);

  const [loading, setLoading] = React.useState(!isNew);
  const [retry, retryLoad] = React.useReducer(n => n + 1, 0);
  const [saving, setSaving] = React.useState(false);
  const [acting, setActing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<FieldErrors>({});
  const [pendingRemovePaymentId, setPendingRemovePaymentId] = React.useState<string | null>(null);

  // Core fields
  const [name, setName] = React.useState('');
  const [amountStr, setAmountStr] = React.useState('');
  const [currency, setCurrency] = React.useState(defaultCurrency || 'CNY');
  const [cyclePreset, setCyclePreset] = React.useState<CyclePreset>('monthly');
  const [intervalValue, setIntervalValue] = React.useState(1);
  const [intervalUnit, setIntervalUnit] = React.useState<IntervalUnit>('month');
  const [nextBillingDate, setNextBillingDate] = React.useState<YmdString>(today);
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
  const detailMissing = !isNew && loadedSub?.id !== subscriptionId;
  const busy = saving || acting;
  const canSave = !busy && !loading && !detailMissing;
  const [payments, setPayments] = React.useState<PaymentRecord[]>([]);

  const notesCountId = React.useId();
  const notesFieldId = React.useId();
  const nextDateLabelId = React.useId();
  const startDateLabelId = React.useId();

  const clearFieldError = React.useCallback((field: ErrorField) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }, []);

  const categoryOptions = React.useMemo<ComboboxOption[]>(() => {
    const set = new Set<string>([...DEFAULT_CATEGORIES, ...existingCategories]);
    if (category.trim()) set.add(category.trim());
    return Array.from(set)
      .filter(Boolean)
      .map((c) => ({ value: c, label: formatCategoryLabel(c) }))
      .sort((a, b) => a.label.localeCompare(b.label, locale === 'zh' ? 'zh-CN' : 'en-US'));
  }, [existingCategories, category, locale]);

  // New defaults apply on the next open. A refresh across midnight must preserve the draft.
  const resetForNew = React.useEffectEvent(() => {
    setError(null);
    setFieldErrors({});
    setPendingRemovePaymentId(null);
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
  });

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
    setPendingRemovePaymentId(null);
    setFieldErrors({});
  }, []);

  React.useEffect(() => {
    if (!open) {
      setLoading(false);
      setLoadedSub(null);
      setError(null);
      return;
    }
    if (subscriptionId === null) {
      setLoading(false);
      resetForNew();
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setFieldErrors({});
    setLoadedSub(null);
    setPayments([]);
    api
      .getSubscription(subscriptionId)
      .then((res) => {
        if (cancelled) return;
        hydrateFromSub(res.subscription, res.payments);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(getErrorMessage(err, 'sub.toast.loadFailed'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, subscriptionId, retry, hydrateFromSub]);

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
    clearFieldError('interval');
  }

  function toggleOffsetChip(days: number) {
    setReminderOffsets((prev) => {
      if (prev.includes(days)) {
        return prev.filter((d) => d !== days);
      }
      if (prev.length >= MAX_REMINDER_OFFSETS) {
        toast.error(t('sub.error.maxOffsets', { max: MAX_REMINDER_OFFSETS }));
        return prev;
      }
      return [...prev, days].sort((a, b) => b - a);
    });
  }

  function handleAddCustomOffset() {
    const n = Number(customOffsetStr.trim());
    if (!Number.isInteger(n) || n < 0 || n > MAX_REMINDER_OFFSET_DAYS) {
      toast.error(t('sub.error.offsetRange', { max: MAX_REMINDER_OFFSET_DAYS }));
      return;
    }
    if (reminderOffsets.includes(n)) {
      setCustomOffsetStr('');
      return;
    }
    if (reminderOffsets.length >= MAX_REMINDER_OFFSETS) {
      toast.error(t('sub.error.maxOffsets', { max: MAX_REMINDER_OFFSETS }));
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

  const reminderPreview = React.useMemo(() => {
    if (status !== 'active') return t('sub.reminder.previewNone');
    if (diffCalendarDays(today, nextBillingDate) < 0) return t('sub.reminder.previewOverdue');
    const nextDate = deriveNextReminderDate(
      { status, nextBillingDate, reminderOffsetsDays: reminderOffsets },
      today,
    );
    if (!nextDate) return t('sub.reminder.previewNone');
    return t('sub.reminder.preview', { date: formatDateShort(nextDate) });
  }, [status, nextBillingDate, reminderOffsets, today, t]);

  async function handleSave() {
    setError(null);
    const errs: FieldErrors = {};

    const trimmedName = name.trim();
    if (!trimmedName) {
      errs.name = t('sub.error.nameRequired');
    } else if (trimmedName.length > 120) {
      errs.name = t('sub.error.nameTooLong');
    }

    const trimmedCategory = category.trim();
    if (trimmedCategory.length > 60) {
      errs.category = t('sub.error.categoryTooLong');
    }

    if (notes.length > 2000) {
      errs.notes = t('sub.error.notesTooLong');
    }

    let amount: number | null = null;
    if (amountStr.trim() !== '') {
      const parsed = Number(amountStr.trim());
      if (!Number.isFinite(parsed) || parsed < 0) {
        errs.amount = t('sub.error.amount');
      } else {
        amount = parsed;
      }
    }

    if (!Number.isInteger(intervalValue) || intervalValue < 1 || intervalValue > 1000) {
      errs.interval = t('sub.error.interval');
    }

    let overdueRepeatHours: number | null = null;
    if (overdueRepeatStr.trim() !== '') {
      const parsed = Number(overdueRepeatStr.trim());
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 168) {
        errs.overdue = t('sub.error.overdue');
      } else {
        overdueRepeatHours = parsed;
      }
    }

    setFieldErrors(errs);
    if (hasErrors(errs)) {
      setError(t('sub.error.fixFields'));
      window.requestAnimationFrame(() => {
        const invalid = document.querySelector<HTMLElement>('dialog.st-modal[open] [aria-invalid="true"]');
        invalid?.focus({ preventScroll: false });
      });
      return;
    }

    const payload = {
      name: trimmedName,
      category: trimmedCategory,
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
        toast.success(t('sub.toast.created'), { description: trimmedName });
      } else {
        await api.updateSubscription(subscriptionId, payload);
        toast.success(t('sub.toast.updated'), { description: trimmedName });
      }
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      const msg = getErrorMessage(err, 'sub.toast.failedSave');
      setError(msg);
      toast.error(t('sub.toast.saveFailed'), { description: msg });
    } finally {
      setSaving(false);
    }
  }

  async function handleQuickRenew() {
    if (!subscriptionId) return;
    setActing(true);
    try {
      const res = await api.renewSubscription(subscriptionId, {});
      toast.success(t('sub.toast.renewed'), {
        description: t('sub.toast.renewedDesc', { date: res.subscription.nextBillingDate }),
      });
      // Apply the committed renewal without reloading (or discarding) the draft.
      setLoadedSub(res.subscription);
      setNextBillingDate(res.subscription.nextBillingDate);
      setPayments(prev => [res.payment, ...prev]);
      await onSaved();
    } catch (err) {
      toast.error(t('sub.toast.renewFailed'), {
        description: getErrorMessage(err, 'sub.toast.unableRenew'),
      });
    } finally {
      setActing(false);
    }
  }

  async function handleAcknowledge() {
    if (!subscriptionId) return;
    setActing(true);
    try {
      const res = await api.acknowledgeOverdue(subscriptionId);
      toast.info(t('sub.toast.acked'));
      setLoadedSub(res.subscription);
      await onSaved();
    } catch (err) {
      toast.error(t('sub.toast.actionFailed'), {
        description: getErrorMessage(err, 'sub.toast.unableAck'),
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
      const sentRows = res.results.filter((r) => r.status === 'sent');
      const failedRows = res.results.filter((r) => r.status !== 'sent');
      const sent = sentRows.length;
      const detail = failedRows
        .map((r) => `${formatChannelLabel(r.channelId, r.channelId)}: ${describeChannelFailure(r.error || r.status)}`)
        .join('；');
      if (sent > 0 && failedRows.length === 0) {
        toast.success(t('sub.toast.testSent'), {
          description: t('sub.toast.testSentDesc', { count: sent }),
        });
      } else if (sent > 0) {
        toast.error(t('sub.toast.testPartial'), {
          description: t('sub.toast.testPartialDesc', {
            sent,
            failed: failedRows.length,
            detail,
          }),
        });
      } else {
        toast.error(t('sub.toast.testNoneSent'), {
          description: detail || t('sub.toast.testFailed'),
        });
      }
    } catch (err) {
      toast.error(t('sub.toast.testError'), {
        description: getErrorMessage(err, 'sub.toast.unableTest'),
      });
    } finally {
      setActing(false);
    }
  }

  async function handleDeletePayment(paymentId: string) {
    if (!subscriptionId) return;
    setActing(true);
    try {
      await api.deletePayment(subscriptionId, paymentId);
      setPayments((prev) => prev.filter((p) => p.id !== paymentId));
      setPendingRemovePaymentId(null);
      toast.info(t('sub.toast.paymentRemoved'), {
        description: t('sub.toast.paymentRemovedDesc'),
      });
      await onSaved();
    } catch (err) {
      toast.error(t('sub.toast.deleteFailed'), {
        description: getErrorMessage(err, 'sub.toast.unableDeletePayment'),
      });
    } finally {
      setActing(false);
    }
  }

  async function handleDeleteSubscription() {
    if (!subscriptionId) return;
    setActing(true);
    try {
      await api.deleteSubscription(subscriptionId);
      toast.success(t('sub.toast.deleted'));
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(t('sub.toast.deleteFailed'), {
        description: getErrorMessage(err, 'sub.toast.unableDelete'),
      });
    } finally {
      setActing(false);
    }
  }

  const customExtraOffsets = reminderOffsets.filter(
    (d) => !(QUICK_OFFSET_CHIPS as readonly number[]).includes(d),
  );

  const title = isNew
    ? t('sub.title.new')
    : loadedSub
      ? loadedSub.name
      : loading
        ? t('sub.title.loading')
        : t('sub.title.edit');

  const description = isNew
    ? t('sub.desc.new')
    : loadedSub
      ? loadedSub.nextReminderDate
        ? t('sub.desc.edit', {
            due: formatDateShort(loadedSub.nextBillingDate),
            nextAlert: formatDateShort(loadedSub.nextReminderDate),
          })
        : t('sub.desc.editNoAlert', { due: formatDateShort(loadedSub.nextBillingDate) })
      : loading
        ? t('sub.desc.loading')
        : undefined;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      size="lg"
      testId="subscription-dialog"
      focusKey={loading ? 'loading' : loadedSub?.id ?? 'new'}
      className="st-sub-modal"
      bodyClassName="st-sub-modal__body"
      closeLabel={t('sub.closeLabel')}
      dismissible={!busy}
      initialFocusRef={nameRef}
      onSubmit={() => {
        if (canSave) void handleSave();
      }}
      footerLeading={<span className="st-modal__hint">{t('sub.keyboardHint')}</span>}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            {t('sub.action.cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={!canSave}>
            {saving ? t('sub.action.saving') : isNew ? t('sub.action.create') : t('sub.action.save')}
          </Button>
        </>
      }
    >
      {loading || (detailMissing && !error) ? (
        <div className="st-form-stack">
          <Skeleton shape="line" width="45%" />
          <Skeleton shape="block" height={36} />
          <Skeleton shape="line" width="60%" />
          <Skeleton shape="block" height={36} />
          <Skeleton shape="block" height={96} />
        </div>
      ) : detailMissing ? (
        <div className="st-form-stack">
          <div className="st-form-error" role="alert">{error ?? t('sub.toast.loadFailed')}</div>
          <Button variant="ghost" onClick={retryLoad}>{t('session.retry')}</Button>
        </div>
      ) : (
        <div className="st-sub-dialog" inert={busy}>
          {!isNew && loadedSub && (
            <div className="st-sub-quickbar">
              <div className="st-sub-quickbar__status">
                <Badge size="sm">
                  {loadedSub.status === 'active'
                    ? t('sub.status.active')
                    : loadedSub.status === 'paused'
                      ? t('sub.status.paused')
                      : t('sub.status.canceled')}
                </Badge>
                {loadedSub.status === 'active' && (
                  <Badge dot data-expiry={expiryState(loadedSub.daysRemaining)}>
                    {formatDaysRemaining(loadedSub.daysRemaining)}
                  </Badge>
                )}
              </div>
              <div className="st-row-actions" style={{ flexWrap: 'wrap' }}>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleQuickRenew}
                  disabled={busy || loadedSub.status !== 'active' || nextBillingDate !== loadedSub.nextBillingDate}
                >
                  {t('sub.action.renew')}
                </Button>
                <Button variant="soft" size="sm" onClick={handleTestNotify} disabled={busy}>
                  {t('sub.action.testNotify')}
                </Button>
                {loadedSub.daysRemaining < 0 && !loadedSub.overdueAcknowledgedAt && (
                  <Button variant="ghost" size="sm" onClick={handleAcknowledge} disabled={busy}>
                    {t('sub.action.acknowledge')}
                  </Button>
                )}
              </div>
            </div>
          )}

          {error && (
            <div className="st-form-error" role="alert">
              {error}
            </div>
          )}

          <div className="st-sub-grid">
            <section className="st-form-section">
                <div className="st-form-section__head">
                  <h3 className="st-form-section__title">{t('sub.section.basics')}</h3>
                  <p className="st-form-section__desc">{t('sub.section.basicsDesc')}</p>
                </div>

                {!isNew && (
                  <Field as="div">
                    <FieldLabel>{t('sub.field.status')}</FieldLabel>
                    <Segmented
                      aria-label={t('sub.field.status')}
                      options={[
                        { value: 'active', label: t('sub.status.active') },
                        { value: 'paused', label: t('sub.status.paused') },
                        { value: 'canceled', label: t('sub.status.canceled') },
                      ]}
                      value={status}
                      onValueChange={(v) => setStatus(v as SubscriptionStatus)}
                    />
                  </Field>
                )}

                <Field>
                  <FieldLabel>{t('sub.field.name')}</FieldLabel>
                  <Input
                    ref={nameRef}
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      clearFieldError('name');
                    }}
                    placeholder={t('sub.field.namePlaceholder')}
                    aria-invalid={fieldErrors.name ? 'true' : undefined}
                    aria-required="true"
                    autoComplete="off"
                  />
                  {fieldErrors.name && <FieldError>{fieldErrors.name}</FieldError>}
                </Field>

                <div className="st-form-grid">
                  <Field>
                    <FieldLabel>{t('sub.field.amount')}</FieldLabel>
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      className="tabular"
                      value={amountStr}
                      onChange={(e) => {
                        setAmountStr(e.target.value);
                        clearFieldError('amount');
                      }}
                      placeholder={t('sub.field.amountPlaceholder')}
                      aria-invalid={fieldErrors.amount ? 'true' : undefined}
                    />
                    {fieldErrors.amount && <FieldError>{fieldErrors.amount}</FieldError>}
                  </Field>

                  <Field as="div">
                    <FieldLabel>{t('sub.field.currency')}</FieldLabel>
                    <Select
                      label={t('sub.field.currency')}
                      options={CURRENCY_OPTIONS}
                      value={currency}
                      onValueChange={setCurrency}
                    />
                  </Field>
                </div>

                <Field as="div">
                  <FieldLabel>{t('sub.field.category')}</FieldLabel>
                  <Combobox
                    key={locale}
                    options={categoryOptions}
                    label={t('sub.field.category')}
                    placeholder={t('sub.field.categoryPlaceholder')}
                    empty={() => t('fabric.combobox.nothingFound')}
                    value={category || null}
                    onValueChange={(val) => setCategory(val)}
                    create={{
                      label: (q) => t('sub.field.categoryCreate', { query: q }),
                      make: (q) => ({ value: q, label: q }),
                    }}
                  />
                  {fieldErrors.category && <FieldError>{fieldErrors.category}</FieldError>}
                </Field>
            </section>

            <section className="st-form-section">
                <div className="st-form-section__head">
                  <h3 className="st-form-section__title">{t('sub.section.billing')}</h3>
                  <p className="st-form-section__desc">{t('sub.section.billingDesc')}</p>
                </div>

                <Field as="div">
                  <FieldLabel>{t('sub.field.cycle')}</FieldLabel>
                  <Segmented
                    aria-label={t('sub.field.cycle')}
                    options={[
                      { value: 'weekly', label: t('sub.cycle.weekly') },
                      { value: 'monthly', label: t('sub.cycle.monthly') },
                      { value: 'quarterly', label: t('sub.cycle.quarterly') },
                      { value: 'yearly', label: t('sub.cycle.yearly') },
                      { value: 'custom', label: t('sub.cycle.custom') },
                    ]}
                    value={cyclePreset}
                    onValueChange={handlePresetChange}
                  />
                  {cyclePreset === 'custom' && (
                    <div className="st-form-grid" style={{ marginTop: 8 }}>
                      <Field>
                        <FieldLabel>{t('sub.cycle.every')}</FieldLabel>
                        <Input
                          type="number"
                          min={1}
                          max={1000}
                          className="tabular"
                          value={intervalValue}
                          onChange={(e) => {
                            setIntervalValue(Math.max(1, Math.min(1000, Number(e.target.value) || 1)));
                            clearFieldError('interval');
                          }}
                          aria-invalid={fieldErrors.interval ? 'true' : undefined}
                        />
                      </Field>
                      <Field as="div">
                        <FieldLabel>{t('sub.cycle.unit')}</FieldLabel>
                        <Select
                          label={t('sub.cycle.unit')}
                          options={[
                            { value: 'day', label: t('sub.cycle.unit.day') },
                            { value: 'month', label: t('sub.cycle.unit.month') },
                            { value: 'year', label: t('sub.cycle.unit.year') },
                          ]}
                          value={intervalUnit}
                          onValueChange={(v) => {
                            const unit = v as IntervalUnit;
                            setIntervalUnit(unit);
                            if (unit !== 'month') setEndOfMonth(false);
                            clearFieldError('interval');
                          }}
                        />
                      </Field>
                    </div>
                  )}
                  {fieldErrors.interval && <FieldError>{fieldErrors.interval}</FieldError>}
                </Field>

                <Field as="div">
                  <FieldLabel id={nextDateLabelId}>{t('sub.field.nextBilling')}</FieldLabel>
                  <DatePicker
                    value={ymdToLocalDate(nextBillingDate)}
                    onValueChange={(d) => setNextBillingDate(localDateToYmd(d))}
                    placeholder={t('fabric.calendar.placeholder')}
                    panelLabel={t('fabric.calendar.chooseDate')}
                    aria-labelledby={nextDateLabelId}
                  />
                  {lunarPreview && (
                    <FieldHint>{t('format.lunarPreview', { date: lunarPreview })}</FieldHint>
                  )}
                </Field>

                <Field as="div">
                  <FieldLabel>{t('sub.field.policy')}</FieldLabel>
                  <Segmented
                    aria-label={t('sub.field.policy')}
                    options={[
                      { value: 'manual_renew', label: t('sub.policy.manual') },
                      { value: 'auto_advance', label: t('sub.policy.auto') },
                      { value: 'reset_on_pay', label: t('sub.policy.reset') },
                    ]}
                    value={renewalPolicy}
                    onValueChange={(v) => setRenewalPolicy(v as RenewalPolicy)}
                  />
                  <FieldHint>
                    {renewalPolicy === 'auto_advance'
                      ? t('sub.policy.hint.auto')
                      : renewalPolicy === 'reset_on_pay'
                        ? t('sub.policy.hint.reset')
                        : t('sub.policy.hint.manual')}
                  </FieldHint>
                </Field>
            </section>

            <section className="st-form-section">
                <div className="st-form-section__head">
                  <h3 className="st-form-section__title">{t('sub.section.reminders')}</h3>
                  <p className="st-form-section__desc">{t('sub.section.remindersDesc')}</p>
                </div>

                <Field as="div">
                  <FieldLabel>{t('sub.field.reminders')}</FieldLabel>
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
                          {d === 0 ? t('sub.field.offsetDueDay') : t('sub.field.offsetDays', { days: d })}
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
                        title={t('sub.field.offsetRemoveTitle')}
                      >
                        {t('sub.field.offsetChip', { days: d })}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="st-chip"
                      aria-pressed={reminderOffsets.length === 0}
                      onClick={() => setReminderOffsets([])}
                    >
                      {t('sub.action.mute')}
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                    <Input
                      type="number"
                      min={0}
                      max={MAX_REMINDER_OFFSET_DAYS}
                      style={{ flex: 1, minWidth: 0 }}
                      placeholder={t('sub.field.customOffsetPlaceholder')}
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
                      {t('sub.action.add')}
                    </Button>
                  </div>
                  <FieldHint>{reminderPreview}</FieldHint>
                </Field>
            </section>

            <Accordion
                key={`${open ? 'open' : 'closed'}-${subscriptionId ?? 'new'}`}
                defaultValue={-1}
              >
                <AccordionItem title={t('sub.section.more')}>
                  <div className="st-form-stack" style={{ paddingTop: 4 }}>
                    <Field as="div">
                      <FieldLabel>{t('sub.field.calendarType')}</FieldLabel>
                      <Segmented
                        aria-label={t('sub.field.calendarType')}
                        options={[
                          { value: 'solar', label: t('sub.calendar.solar') },
                          { value: 'lunar', label: t('sub.calendar.lunar') },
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
                          <div style={{ fontSize: 13, fontWeight: 500 }}>
                            {t('sub.endOfMonth.title')}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--fabric-text-dim)' }}>
                            {t('sub.endOfMonth.hint')}
                          </div>
                        </div>
                        <Switch
                          checked={endOfMonth}
                          onCheckedChange={setEndOfMonth}
                          aria-label={t('sub.endOfMonth.title')}
                        />
                      </SwitchRow>
                    )}

                    <Field>
                      <FieldLabel>{t('sub.field.overdueRepeat')}</FieldLabel>
                      <Input
                        type="number"
                        min={1}
                        max={168}
                        className="tabular"
                        placeholder={t('sub.field.overdueRepeatPlaceholder')}
                        value={overdueRepeatStr}
                        onChange={(e) => {
                          setOverdueRepeatStr(e.target.value);
                          clearFieldError('overdue');
                        }}
                        aria-invalid={fieldErrors.overdue ? 'true' : undefined}
                      />
                      {fieldErrors.overdue && <FieldError>{fieldErrors.overdue}</FieldError>}
                      <FieldHint>{t('sub.overdueRepeat.hint')}</FieldHint>
                    </Field>

                    <Field as="div">
                      <FieldLabel id={startDateLabelId}>{t('sub.field.startDate')}</FieldLabel>
                      <DatePicker
                        value={ymdToLocalDate(startDate)}
                        onValueChange={(d) => setStartDate(localDateToYmd(d))}
                        placeholder={t('sub.field.startDatePlaceholder')}
                        panelLabel={t('fabric.calendar.chooseDate')}
                        aria-labelledby={startDateLabelId}
                      />
                    </Field>

                    <Field as="div">
                      <FieldLabel htmlFor={notesFieldId}>{t('sub.field.notes')}</FieldLabel>
                      <Textarea
                        id={notesFieldId}
                        autoGrow
                        max={2000}
                        aria-describedby={notesCountId}
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder={t('sub.field.notesPlaceholder')}
                      />
                      <FieldFoot>
                        <FieldHint>{t('sub.notes.hint')}</FieldHint>
                        <FieldCount id={notesCountId} />
                      </FieldFoot>
                      {fieldErrors.notes && <FieldError>{fieldErrors.notes}</FieldError>}
                    </Field>
                  </div>
                </AccordionItem>
            </Accordion>
          </div>

          {!isNew && (
            <section className="st-form-section">
              <div className="st-form-section__head st-form-section__head--row">
                <div>
                  <h3 className="st-form-section__title">{t('sub.section.history')}</h3>
                </div>
                <Badge size="sm">{t('sub.history.count', { count: payments.length })}</Badge>
              </div>
              {payments.length === 0 ? (
                <p className="st-empty-line">{t('sub.history.empty')}</p>
              ) : (
                <div className="st-list">
                  {payments.map((p) => {
                    const removing = pendingRemovePaymentId === p.id;
                    return (
                      <div key={p.id} className="st-list__row">
                        <div className="st-list__main">
                          <div className="st-list__title tabular">
                            <span>{formatMoney(p.amount, p.currency)}</span>
                            <Badge size="sm">{formatPaymentKind(p.kind)}</Badge>
                          </div>
                          <div className="st-list__meta">
                            {t('format.paymentRange', {
                              start: p.periodStart,
                              end: p.periodEnd,
                              date: formatIsoShort(p.paidAt, defaultTimezone),
                            })}
                            {p.note ? ` · ${p.note}` : ''}
                          </div>
                        </div>
                        {removing ? (
                          <div className="st-row-actions">
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() => void handleDeletePayment(p.id)}
                            >
                              {t('sub.action.confirmRemove')}
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setPendingRemovePaymentId(null)}
                            >
                              {t('common.cancel')}
                            </Button>
                          </div>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setPendingRemovePaymentId(p.id)}
                            title={t('sub.action.removePaymentTitle')}
                          >
                            {t('sub.action.removePayment')}
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {!isNew && (
            <section className="st-form-section st-form-section--danger">
              <div className="st-danger-box">
                <div className="st-danger-box__text">
                  <strong>{t('sub.danger.title')}</strong>
                  {t('sub.danger.desc')}
                </div>
                <HoldButton
                  label={t('sub.action.holdDelete')}
                  doneLabel={t('sub.action.deleted')}
                  onConfirm={handleDeleteSubscription}
                />
              </div>
            </section>
          )}
        </div>
      )}
    </Modal>
  );
}
