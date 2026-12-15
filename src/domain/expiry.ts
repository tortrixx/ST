/** Match the dashboard's seven-day window in reminders and subscription views. */
export function expiryState(days: number) {
  if (days < 0) return 'overdue';
  if (days === 0) return 'today';
  return days <= 7 ? 'upcoming' : 'later';
}
