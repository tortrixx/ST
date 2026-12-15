import { ApiError } from '@/client/api/client';
import { getLocale, t, type MessageKey } from '@/client/i18n';

const CODE_MESSAGES: Record<string, MessageKey> = {
  BAD_REQUEST: 'api.BAD_REQUEST',
  VALIDATION_ERROR: 'api.VALIDATION_ERROR',
  UNAUTHORIZED: 'api.UNAUTHORIZED',
  INVALID_CREDENTIALS: 'api.INVALID_CREDENTIALS',
  INVALID_PASSWORD: 'api.INVALID_PASSWORD',
  SETUP_REQUIRED: 'api.SETUP_REQUIRED',
  ALREADY_SETUP: 'api.ALREADY_SETUP',
  NOT_FOUND: 'api.NOT_FOUND',
  CONFLICT: 'api.CONFLICT',
  SUBSCRIPTION_NOT_ACTIVE: 'api.SUBSCRIPTION_NOT_ACTIVE',
  SSRF_BLOCKED: 'api.SSRF_BLOCKED',
  RATE_LIMITED: 'api.RATE_LIMITED',
  INTERNAL_ERROR: 'api.INTERNAL_ERROR',
  RESTORE_ERROR: 'api.RESTORE_ERROR',
  CSRF_BLOCKED: 'api.CSRF_BLOCKED',
  UNSUPPORTED_MEDIA_TYPE: 'api.UNSUPPORTED_MEDIA_TYPE',
  PAYLOAD_TOO_LARGE: 'api.PAYLOAD_TOO_LARGE',
};

/** Chinese translations for the most common server-side validation messages. */
const VALIDATION_PATTERNS: Array<[RegExp, string]> = [
  [/Password must be between/i, '密码长度需在 8 到 256 个字符之间。'],
  [/newPassword must be between/i, '新密码长度需在 8 到 256 个字符之间。'],
  [/Username is required/i, '请填写用户名。'],
  [/Invalid username or password/i, '用户名或密码错误。'],
  [/Current password is incorrect/i, '当前密码不正确。'],
  [/adminUsername must be/i, '管理员用户名长度需为 1–64 个字符。'],
  [/Invalid timezone/i, '时区无效，请重新选择。'],
  [/Unsupported currency/i, '不支持的货币，请重新选择。'],
  [/digestHour must be/i, '每日摘要时间需为 0–23 的整数。'],
  [/Subscription name/i, '订阅名称不能为空，且不超过 120 个字符。'],
  [/category must be at most/i, '分类名称不能超过 60 个字符。'],
  [/notes must be at most/i, '备注不能超过 2000 个字符。'],
  [/message must be at most/i, '消息内容不能超过 4000 个字符。'],
  [/title must be at most/i, '标题不能超过 200 个字符。'],
  [/channelIds must contain at most/i, '通知渠道数量超出上限。'],
  [/Request body is too large/i, '备份或请求内容过大（最大 10 MB）。'],
  [/must be a boolean/i, '部分开关参数格式无效，请刷新页面后重试。'],
  [/Invalid status filter/i, '状态筛选条件无效。'],
  [/Invalid status/i, '订阅状态无效。'],
  [/Invalid renewalPolicy/i, '续订策略无效。'],
  [/Invalid calendarType/i, '日历类型无效。'],
  [/Invalid billing interval/i, '账单间隔无效（需为 1–1000 的整数）。'],
  [/nextBillingDate.*(between|solar date|1900|2100|supported)/i, '下次账单日需在 1900–2100 年范围内。'],
  [/nextBillingDate must be/i, '下次账单日格式无效（YYYY-MM-DD）。'],
  [/startDate.*(between|solar date|1900|2100|supported)/i, '开始日期需在 1900–2100 年范围内。'],
  [/startDate must be/i, '开始日期格式无效（YYYY-MM-DD）。'],
  [/amount must be/i, '金额必须是非负数。'],
  [/reminderOffsetsDays|reminder offset/i, '提前提醒天数设置无效（0–365 的整数，最多 10 个）。'],
  [/overdueRepeatHours/i, '逾期重复提醒间隔需为 1–168 的整数。'],
  [/paidAt must be between/i, '实付日期需在 1900–2100 年范围内。'],
  [/paidAt must be/i, '实付日期格式无效（YYYY-MM-DD）。'],
  [/paidAt.*future|future.*paidAt/i, '实付日期不能晚于今天。'],
  [/Renewal would move nextBillingDate/i, '续订后的账单日超出支持范围（1900–2100 年）。'],
  [/cycles must be/i, '续订周期数需为 1–120 的整数。'],
  [/Invalid channelId/i, '通知渠道无效。'],
  [/fromEmail must be a valid email/i, '发件人邮箱格式无效，请填写完整邮箱地址（例如 alerts@yourdomain.com）。'],
  [/toEmail must be a valid email/i, '收件人邮箱格式无效，请填写完整邮箱地址。'],
  [/mode must be/i, '恢复模式无效（merge 或 replace）。'],
  [/backup payload is required/i, '缺少备份数据。'],
  [/backup/i, '备份文件内容无效，请检查后重试。'],
];

function translateApiError(err: ApiError): string {
  const codeKey = err.code ? CODE_MESSAGES[err.code] : undefined;
  if (err.code === 'VALIDATION_ERROR' || err.code === 'BAD_REQUEST' || err.code === 'RESTORE_ERROR') {
    for (const [pattern, message] of VALIDATION_PATTERNS) {
      if (pattern.test(err.message)) return message;
    }
  }
  if (codeKey) return t(codeKey);
  if (/invalid username or password/i.test(err.message)) return t('api.INVALID_CREDENTIALS');
  if (/current password is incorrect/i.test(err.message)) return t('api.INVALID_PASSWORD');
  if (/authentication required/i.test(err.message)) return t('api.UNAUTHORIZED');
  if (/setup has already been completed/i.test(err.message)) return t('api.ALREADY_SETUP');
  if (/initial setup required/i.test(err.message)) return t('api.SETUP_REQUIRED');
  return t('api.UNKNOWN');
}

/**
 * Convert an unknown thrown value into a user-facing message in the active
 * language. English keeps the server's exact text; Chinese maps stable error
 * codes and common validation patterns so no English leaks into the UI.
 */
export function getErrorMessage(err: unknown, fallbackKey: MessageKey = 'api.UNKNOWN'): string {
  const locale = getLocale();
  if (err instanceof ApiError) {
    if (locale === 'en') return err.message || t(fallbackKey);
    return translateApiError(err);
  }
  if (err instanceof TypeError) {
    return t('api.NETWORK');
  }
  if (locale === 'en') {
    if (err instanceof Error && err.message) return err.message;
    return t(fallbackKey);
  }
  return t(fallbackKey);
}

export function isUnauthorized(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

/**
 * Localize a raw channel delivery/test failure. English keeps the technical detail (useful for
 * debugging). Chinese maps common failure classes to clear guidance instead of leaking raw English
 * adapter messages or upstream excerpts into toasts/modals; full details remain in Activity Logs.
 */
export function describeChannelFailure(raw?: string | null): string {
  const detail = (raw ?? '').trim();
  if (getLocale() === 'en') return detail || t('channels.test.deliveryFailed');
  if (!detail) return t('channels.test.deliveryFailed');
  if (/ssrf|private|loopback|blocked|not allowed|reserved|内网/i.test(detail)) {
    return '目标地址被安全策略拦截（禁止内网/本地/保留地址）。';
  }
  if (/timeout|timed out|abort/i.test(detail)) {
    return '请求超时，请检查网络或目标地址。';
  }
  if (/domain is not verified|domain[^\n]{0,40}not verified/i.test(detail)) {
    return '发件域名尚未在 Resend 验证，请先在 Resend 控制台验证该域名，并让发件邮箱使用已验证的域名。';
  }
  if (/only send testing emails to your own|verify a domain at resend/i.test(detail)) {
    return '当前只能向 Resend 账户自己的邮箱发送测试邮件；请先在 Resend 验证发件域名。';
  }
  if (/api key is invalid|api key is not active|api key is suspended|missing api key/i.test(detail)) {
    return 'Resend API 密钥无效、已停用或未激活，请在 Resend 控制台确认账户与密钥状态，并重新创建有效密钥。';
  }
  if (/Resend requires apiKey, fromEmail, and toEmail/i.test(detail)) {
    return '请填写 Resend API 密钥、发件人邮箱和收件人邮箱。';
  }
  if (/headers?json|valid json|requires|missing|must be|invalid|not configured|未配置/i.test(detail)) {
    return '渠道配置不完整或格式无效，请检查必填项、URL 与自定义请求头 JSON。';
  }
  if (/fetch failed|network|enotfound|econn|tls|socket/i.test(detail)) {
    return '无法连接上游服务，请检查网络或目标地址。';
  }
  const http = /HTTP\s*(\d{3})/i.exec(detail);
  if (http) return `上游返回 HTTP ${http[1]}，请检查渠道配置或查看活动日志。`;
  return '发送失败，请检查渠道配置或查看活动日志。';
}
