/** Match the dashboard's seven-day window in reminders and subscription views. */
export const EXPIRY_WINDOW_DAYS = 7;

export function expiryState(days: number) {
  if (days < 0) return 'overdue';
  if (days === 0) return 'today';
  return days <= EXPIRY_WINDOW_DAYS ? 'upcoming' : 'later';
}
