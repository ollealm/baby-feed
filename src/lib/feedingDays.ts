import { Feeding } from './types';
import { getDayStart, localDateKey } from './utils';

/** YYYY-MM-DD of the day (per the day break) a time belongs to. */
export function feedingDayKey(time: string | number | Date, dayBreakHour: number): string {
  return localDateKey(getDayStart(new Date(time), dayBreakHour));
}

/**
 * Past days left out of feeding statistics: those marked as not tracked, plus
 * days with no feedings logged at all (the baby always eats, so nothing was tracked).
 */
export function untrackedFeedingDays(
  feedings: Feeding[],
  excludedDays: Set<string>,
  dayBreakHour: number,
  now: Date,
): Set<string> {
  const untracked = new Set(excludedDays);
  if (feedings.length === 0) return untracked;

  const logged = new Set(feedings.map(f => feedingDayKey(f.time, dayBreakHour)));
  const oldest = Math.min(...feedings.map(f => new Date(f.time).getTime()));
  const todayStart = getDayStart(now, dayBreakHour).getTime();
  // Stepped by calendar date so DST changes keep the day break on the configured hour
  for (let d = getDayStart(new Date(oldest), dayBreakHour); d.getTime() < todayStart; d.setDate(d.getDate() + 1)) {
    const key = localDateKey(d);
    if (!logged.has(key)) untracked.add(key);
  }
  return untracked;
}

/** Feedings on tracked days only. */
export function trackedFeedings(feedings: Feeding[], untracked: Set<string>, dayBreakHour: number): Feeding[] {
  if (untracked.size === 0) return feedings;
  return feedings.filter(f => !untracked.has(feedingDayKey(f.time, dayBreakHour)));
}
