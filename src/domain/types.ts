export type YmdString = string; // Civil calendar date 'YYYY-MM-DD'
export type IsoTimestamp = string; // ISO 8601 UTC timestamp

export type SubscriptionStatus = 'active' | 'paused' | 'canceled';
export type RenewalPolicy = 'auto_advance' | 'manual_renew' | 'reset_on_pay';
export type CalendarType = 'solar' | 'lunar';
export type IntervalUnit = 'day' | 'month' | 'year';
export type CyclePreset = 'weekly' | 'monthly' | 'quarterly' | 'yearly' | 'custom';
export type PaymentKind = 'initial' | 'manual' | 'auto';

export type ChannelId =
  | 'telegram'
  | 'bark'
  | 'notifyx'
  | 'webhook'
  | 'wecom'
  | 'resend'
  | 'gotify'
  | 'serverchan'
  | 'pushplus'
  | 'ntfy'
  | 'wpush';

export interface BillingSchedule {
  calendarType: CalendarType;
  intervalValue: number; // 1..1000
  intervalUnit: IntervalUnit;
  endOfMonth: boolean; // Effective only when calendarType === 'solar' && intervalUnit === 'month'
}

export interface Subscription {
  id: string;
  name: string;
  category: string;
  status: SubscriptionStatus;
  renewalPolicy: RenewalPolicy;
  calendarType: CalendarType;
  intervalValue: number;
  intervalUnit: IntervalUnit;
  endOfMonth: boolean;
  startDate: YmdString | null;
  nextBillingDate: YmdString;
  amount: number | null;
  currency: string;
  reminderOffsetsDays: number[];
  overdueRepeatHours: number | null;
  overdueAcknowledgedAt: IsoTimestamp | null;
  notes: string;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface PaymentRecord {
  id: string;
  subscriptionId: string;
  paidAt: IsoTimestamp;
  amount: number | null;
  currency: string;
  kind: PaymentKind;
  periodStart: YmdString;
  periodEnd: YmdString;
  note: string;
  createdAt: IsoTimestamp;
}

export interface LunarDate {
  year: number;
  month: number; // 1..12
  day: number; // 1..30
  isLeap: boolean;
  yearStr: string;
  monthStr: string;
  dayStr: string;
  fullStr: string;
}

export interface ExchangeRates {
  base: string;
  rates: Record<string, number>;
  fetchedAt: IsoTimestamp;
}

export interface AutoAdvancePaymentDraft {
  kind: 'auto';
  amount: number | null;
  currency: string;
  periodStart: YmdString;
  periodEnd: YmdString;
}

export interface CatchUpAutoAdvanceResult {
  nextBillingDate: YmdString;
  overdueAcknowledgedAt: IsoTimestamp | null;
  advancedCycles: number;
  hitCatchupCap: boolean;
  autoPayments: AutoAdvancePaymentDraft[];
}

export interface RenewSubscriptionOptions {
  paidAtYmd: YmdString;
  amount?: number | null;
  cycles?: number;
  note?: string;
}

export interface RenewSubscriptionResult {
  nextBillingDate: YmdString;
  overdueAcknowledgedAt: null;
  payment: {
    kind: 'manual';
    amount: number | null;
    currency: string;
    periodStart: YmdString;
    periodEnd: YmdString;
    note: string;
  };
}

export type ReminderCandidate =
  | {
      kind: 'offset';
      offsetDays: number;
      ruleKey: string;
      dedupeKey: string;
      daysRemaining: number;
    }
  | {
      kind: 'overdue';
      bucket: number;
      ruleKey: 'overdue';
      dedupeKey: string;
      daysRemaining: number;
    };

export interface ReminderEvaluation {
  daysRemaining: number;
  candidates: ReminderCandidate[];
}
