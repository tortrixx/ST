export const en = {
  // Page head
  'analytics.title': 'Analytics',
  'analytics.subtitle': 'Normalized monthly commitment vs. actual payment ledger in {currency}.',
  'analytics.rates': 'Rates: {source}',
  'analytics.rates.live': 'Live',
  'analytics.rates.cache': 'Cached',
  'analytics.rates.fallback': 'Fallback',
  'analytics.normalizedView': 'Normalized view',

  // Cashflow chart
  'analytics.cashflow.skipped': 'Excluded {count} subscriptions without a usable exchange rate.',
  'analytics.series.cumulative': 'Cumulative due',
  'analytics.series.daily': 'Daily due',
  'analytics.cashflow.title': 'Upcoming {days}-day cashflow schedule',
  'analytics.cashflow.projected': 'projected across {days}d',
  'analytics.cashflow.chartTitle': 'Upcoming {days}-day projected subscription renewals',
  'analytics.cashflow.rangeLabel': 'Cashflow horizon',
  'analytics.range.days7': '7D',
  'analytics.range.days30': '30D',

  // Category MRR chart
  'analytics.category.title': 'Monthly recurring spend by category',
  'analytics.category.perMonth': '/ mo',
  'analytics.category.chartTitle': 'MRR by Category',
  'analytics.category.empty': 'Add active subscriptions with amounts to see category breakdown.',

  // Run-rate vs actual spend chart
  'analytics.spend.title': 'Run-rate vs. actual spend',
  'analytics.spend.paidThisMonth': 'paid this month',
  'analytics.spend.chartTitle': 'MRR vs Actual Spend',
  'analytics.spend.amountName': 'Amount',
  'analytics.spend.label.mrr': 'MRR',
  'analytics.spend.label.paidMonth': 'Paid',
  'analytics.spend.label.ytdAvg': 'YTD Avg',
  'analytics.spend.label.ytdShort': 'YTD',
  'analytics.spend.label.nextDays': 'Next {days}d',

  // Category breakdown table
  'analytics.table.title': 'Category Breakdown',
  'analytics.table.sub': 'Normalized monthly and annual commitment per group.',
  'analytics.table.category': 'Category',
  'analytics.table.active': 'Active',
  'analytics.table.mrr': 'MRR',
  'analytics.table.arr': 'ARR',
  'analytics.table.empty': 'No active categories yet.',
} as const;

export const zh: Record<keyof typeof en, string> = {
  'analytics.title': '分析',
  'analytics.cashflow.skipped': '有 {count} 个订阅缺少可用汇率，未计入预计到期金额。',
  'analytics.subtitle': '统一折算为 {currency} 后的月度承诺支出与实际付款对比。',
  'analytics.rates': '汇率：{source}',
  'analytics.rates.live': '实时',
  'analytics.rates.cache': '缓存',
  'analytics.rates.fallback': '兜底',
  'analytics.normalizedView': '归一化视图',

  'analytics.series.cumulative': '累计到期',
  'analytics.series.daily': '每日到期',
  'analytics.cashflow.title': '未来 {days} 天现金流计划',
  'analytics.cashflow.projected': '预计未来 {days} 天合计',
  'analytics.cashflow.chartTitle': '未来 {days} 天预计订阅续费',
  'analytics.cashflow.rangeLabel': '现金流时间范围',
  'analytics.range.days7': '7 天',
  'analytics.range.days30': '30 天',

  'analytics.category.title': '各分类月度经常性支出',
  'analytics.category.perMonth': '/ 月',
  'analytics.category.chartTitle': '各分类 MRR',
  'analytics.category.empty': '添加带金额的启用订阅后，即可查看分类支出分布。',

  'analytics.spend.title': '承诺支出与实际支出对比',
  'analytics.spend.paidThisMonth': '本月已付',
  'analytics.spend.chartTitle': 'MRR 与实际支出对比',
  'analytics.spend.amountName': '金额',
  'analytics.spend.label.mrr': 'MRR',
  'analytics.spend.label.paidMonth': '本月实付',
  'analytics.spend.label.ytdAvg': '月均',
  'analytics.spend.label.ytdShort': '月均',
  'analytics.spend.label.nextDays': '未来 {days} 天',

  'analytics.table.title': '分类明细',
  'analytics.table.sub': '各分类按月、按年归一化的承诺支出。',
  'analytics.table.category': '分类',
  'analytics.table.active': '启用数',
  'analytics.table.mrr': 'MRR',
  'analytics.table.arr': 'ARR',
  'analytics.table.empty': '暂无启用中的分类。',
};
