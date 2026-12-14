import * as analytics from './analytics';
import * as auth from './auth';
import * as channels from './channels';
import * as common from './common';
import * as fabric from './fabric';
import * as logs from './logs';
import * as overview from './overview';
import * as settings from './settings';
import * as subscriptions from './subscriptions';

/**
 * Message dictionaries are split per feature area so teams can edit them in
 * parallel without key collisions. Every key is namespaced (nav.*, overview.*,
 * sub.*, settings.*, analytics.*, logs.*, auth.*, channels.*, fabric.*, api.*).
 * `zh` must cover every key in `en`; TypeScript enforces this at build time.
 */
export const en = {
  ...common.en,
  ...overview.en,
  ...subscriptions.en,
  ...fabric.en,
  ...analytics.en,
  ...logs.en,
  ...settings.en,
  ...auth.en,
  ...channels.en,
} as const;

export type MessageKey = keyof typeof en;

export const zh: Record<MessageKey, string> = {
  ...common.zh,
  ...overview.zh,
  ...subscriptions.zh,
  ...fabric.zh,
  ...analytics.zh,
  ...logs.zh,
  ...settings.zh,
  ...auth.zh,
  ...channels.zh,
};
