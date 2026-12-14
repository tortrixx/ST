export const en = {
  // Page head & tabs
  'logs.title': 'Activity Logs',
  'logs.subtitle':
    'Notification delivery audit trail and hourly Cron scheduler execution history.',
  'logs.tabs.label': 'Activity log views',
  'logs.tabs.deliveries': 'Delivery Logs ({count})',
  'logs.tabs.scheduler': 'Scheduler Runs ({count})',
  'logs.system': 'System',

  // Delivery log statuses
  'logs.status.delivered': 'Delivered',
  'logs.status.failed': 'Failed',

  // Delivery logs table
  'logs.deliveries.empty': 'No notification delivery logs recorded yet.',
  'logs.deliveries.time': 'Time',
  'logs.deliveries.channel': 'Channel',
  'logs.deliveries.target': 'Target',
  'logs.deliveries.rule': 'Rule',
  'logs.deliveries.status': 'Status',
  'logs.deliveries.detail': 'Detail',
  'logs.deliveries.loadOlder': 'Load older deliveries',

  // Scheduler runs table
  'logs.runs.empty': 'No hourly scheduler runs recorded yet.',
  'logs.runs.started': 'Started',
  'logs.runs.localHour': 'Local Hour',
  'logs.runs.window': 'Window',
  'logs.runs.checked': 'Checked',
  'logs.runs.matched': 'Matched',
  'logs.runs.sent': 'Sent',
  'logs.runs.autoRenewed': 'Auto-renewed',
  'logs.runs.status': 'Status',
  'logs.runs.inWindow': 'In window',
  'logs.runs.offHour': 'Off-hour',
  'logs.runs.statusOk': 'OK',
  'logs.runs.statusError': 'Error',
  'logs.runs.loadOlder': 'Load older runs',

  // Toasts
  'logs.toast.deliveriesLoadFailed': 'Failed to load delivery logs',
  'logs.toast.unableLoadDeliveries': 'Unable to load delivery logs',
  'logs.toast.runsLoadFailed': 'Failed to load scheduler runs',
  'logs.toast.unableLoadRuns': 'Unable to load scheduler runs',
} as const;

export const zh: Record<keyof typeof en, string> = {
  'logs.title': '活动日志',
  'logs.subtitle': '通知发送审计记录与每小时定时任务的执行历史。',
  'logs.tabs.label': '日志视图',
  'logs.tabs.deliveries': '发送记录（{count}）',
  'logs.tabs.scheduler': '定时任务（{count}）',
  'logs.system': '系统',

  'logs.status.delivered': '已送达',
  'logs.status.failed': '发送失败',

  'logs.deliveries.empty': '暂无通知发送记录。',
  'logs.deliveries.time': '时间',
  'logs.deliveries.channel': '渠道',
  'logs.deliveries.target': '目标',
  'logs.deliveries.rule': '规则',
  'logs.deliveries.status': '状态',
  'logs.deliveries.detail': '详情',
  'logs.deliveries.loadOlder': '加载更早的发送记录',

  'logs.runs.empty': '暂无每小时定时任务运行记录。',
  'logs.runs.started': '开始时间',
  'logs.runs.localHour': '本地小时',
  'logs.runs.window': '摘要窗口',
  'logs.runs.checked': '检查',
  'logs.runs.matched': '命中',
  'logs.runs.sent': '发送',
  'logs.runs.autoRenewed': '自动续订',
  'logs.runs.status': '状态',
  'logs.runs.inWindow': '窗口内',
  'logs.runs.offHour': '窗口外',
  'logs.runs.statusOk': '正常',
  'logs.runs.statusError': '异常',
  'logs.runs.loadOlder': '加载更早的运行记录',

  'logs.toast.deliveriesLoadFailed': '加载发送记录失败',
  'logs.toast.unableLoadDeliveries': '无法加载发送记录',
  'logs.toast.runsLoadFailed': '加载定时任务失败',
  'logs.toast.unableLoadRuns': '无法加载定时任务',
};
