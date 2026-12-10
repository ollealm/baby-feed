'use client';

import { useApp } from '@/lib/context';
import { formatDuration, getDayStart, localDateKey } from '@/lib/utils';
import { feedingKcal, getKcalPer100ml } from '@/lib/nutrition';
import { trackedFeedings, untrackedFeedingDays } from '@/lib/feedingDays';
import { Feeding } from '@/lib/types';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

interface Span { start: number; end: number }

/** Average gap between consecutive feeds, not counting gaps across untracked days. */
function avgInterval(feeds: Feeding[], spans: Span[]): number {
  const gaps = spans.flatMap(({ start, end }) => {
    const times = feeds.map(f => new Date(f.time).getTime()).filter(t => t >= start && t < end).sort((a, b) => a - b);
    return times.slice(1).map((t, i) => t - times[i]);
  });
  return gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
}

function perDay(count: number, days: number): string {
  return days > 1 ? (count / days).toFixed(1) : String(count);
}

export function Stats() {
  const { feedings, feedingExcludedDays, family } = useApp();

  if (!family || feedings.length === 0) return null;

  const dayBreak = family.day_break_hour;
  const now = new Date();
  const todayStart = getDayStart(now, dayBreak);
  const elapsedToday = now.getTime() - todayStart.getTime();
  const oldest = new Date(feedings[feedings.length - 1].time).getTime();

  // Untracked days are skipped: "3 days" means the last 3 days that were tracked
  const untracked = untrackedFeedingDays(feedings, feedingExcludedDays, dayBreak, now);
  const counted = trackedFeedings(feedings, untracked, dayBreak);

  /** Starts of tracked days, newest first, from today back to the first logged day. */
  function trackedDayStarts(includeToday: boolean): Date[] {
    const starts: Date[] = [];
    const d = new Date(todayStart);
    if (!includeToday) d.setDate(d.getDate() - 1);
    for (; d.getTime() + DAY > oldest; d.setDate(d.getDate() - 1)) {
      if (!untracked.has(localDateKey(d))) starts.push(new Date(d));
    }
    return starts;
  }

  /** The most recent `hours` of tracked time, as spans (so a rolling window skips untracked days). */
  function trackedSpans(hours: number): { spans: Span[]; days: number } {
    let need = hours * HOUR;
    const spans: Span[] = [];
    for (const start of trackedDayStarts(true)) {
      if (need <= 0) break;
      const next = new Date(start);
      next.setDate(next.getDate() + 1);
      const end = Math.min(next.getTime(), now.getTime());
      const take = Math.min(end - start.getTime(), need);
      spans.push({ start: end - take, end });
      need -= take;
    }
    return { spans, days: (hours * HOUR - need) / DAY };
  }

  function calcStats(hours: number) {
    const { spans, days } = trackedSpans(hours);
    const feeds = counted.filter(f => {
      const t = new Date(f.time).getTime();
      return spans.some(s => t >= s.start && t < s.end);
    });
    const bottles = feeds.filter(f => !f.is_food);
    const meals = feeds.filter(f => f.is_food);
    const norm = (v: number) => Math.round(days > 1 ? v / days : v);

    const totalMl = bottles.reduce((s, f) => s + f.amount_ml, 0);
    const foodKcal = meals.reduce((s, f) => s + f.amount_ml, 0);
    const totalKcal = feeds.reduce((s, f) => s + feedingKcal(f), 0);

    return {
      formulaMl: norm(totalMl),
      foodKcal: norm(foodKcal),
      totalKcal: norm(totalKcal),
      avgBottle: bottles.length ? Math.round(totalMl / bottles.length) : 0,
      avgMeal: meals.length ? Math.round(foodKcal / meals.length) : 0,
      interval: avgInterval(feeds, spans),
      bottleInterval: avgInterval(bottles, spans),
      bottles: perDay(bottles.length, days),
      meals: perDay(meals.length, days),
      feeds: perDay(feeds.length, days),
    };
  }

  // Average over the last N tracked days of the intake between two offsets from the day start
  const pastDays = trackedDayStarts(false);
  function calcWindow(daysBack: number, from: number, to: number): number | null {
    const days = pastDays.slice(0, daysBack);
    if (days.length === 0) return null;
    const total = days.reduce((sum, start) => {
      const windowStart = start.getTime() + from;
      const windowEnd = start.getTime() + to;
      return sum + counted
        .filter(f => { const t = new Date(f.time).getTime(); return t >= windowStart && t < windowEnd; })
        .reduce((s, f) => s + feedingKcal(f), 0);
    }, 0);
    return Math.round(total / days.length);
  }

  const todayFeeds = feedings.filter(f => new Date(f.time) >= todayStart);
  const todayKcal = Math.round(todayFeeds.reduce((s, f) => s + feedingKcal(f), 0));

  const d1 = calcStats(24);
  const d3 = calcStats(72);
  const d10 = calcStats(240);

  const windows = [1, 3, 10] as const;
  // Up to now (inclusive), and the coming hour, at the same time of day on past days
  const atKcal = windows.map(d => calcWindow(d, 0, elapsedToday + 1));
  const nextKcal = windows.map(d => calcWindow(d, elapsedToday, elapsedToday + HOUR));

  // kcal expressed as ml of the current formula, so the kcal delta reads as "one more/less bottle of X ml"
  const kcalToMl = (kcal: number) => Math.round(kcal * 100 / getKcalPer100ml(family!.current_formula));

  function deltaCell(today: number, usual: number | null, unit: string) {
    if (usual === null) return '—';
    const delta = today - usual;
    const cls = delta < 0 ? 'text-amber-600 dark:text-amber-500' : 'text-emerald-600 dark:text-emerald-500';
    return <span className={cls}>{delta >= 0 ? '+' : '−'}{Math.abs(delta)} {unit}</span>;
  }

  const dur = (ms: number) => ms > 0 ? formatDuration(ms) : '—';
  const triple = (vals: readonly (number | null)[], unit: string) => vals.map(v => v !== null ? `${v} ${unit}` : '—') as Cells;

  return (
    <div className="mt-8">
      <h3 className="text-xs font-semibold text-muted dark:text-dark-muted uppercase tracking-wide">
        Averages
      </h3>
      <div className="mt-2 bg-surface dark:bg-dark-surface rounded-md overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs text-muted dark:text-dark-muted">
              <th className="text-left font-normal py-1.5 px-2"></th>
              <th className="text-right font-normal py-1.5 px-2">1 day</th>
              <th className="text-right font-normal py-1.5 px-2">3 days</th>
              <th className="text-right font-normal py-1.5 px-2">10 days</th>
            </tr>
          </thead>
          <tbody>
            <Row label={`At this time (${todayKcal} kcal)`} values={triple(atKcal, 'kcal')} />
            <Row label="Delta" values={atKcal.map(v => deltaCell(todayKcal, v, 'kcal')) as Cells} />
            <Row label="Delta as formula" values={atKcal.map(v => deltaCell(kcalToMl(todayKcal), v !== null ? kcalToMl(v) : null, 'ml')) as Cells} />
            <Row label="Next hour (total)" values={triple(nextKcal, 'kcal')} />
            <Row label="Next hour (as formula)" values={triple(nextKcal.map(v => v !== null ? kcalToMl(v) : null), 'ml')} />

            <Row label="Formula" values={triple([d1.formulaMl, d3.formulaMl, d10.formulaMl], 'ml')} divider />
            <Row label="Food" values={triple([d1.foodKcal, d3.foodKcal, d10.foodKcal], 'kcal')} />
            <Row label="Total" values={triple([d1.totalKcal, d3.totalKcal, d10.totalKcal], 'kcal')} />

            <Row label="Avg bottle" values={triple([d1.avgBottle, d3.avgBottle, d10.avgBottle], 'ml')} divider />
            <Row label="Avg meal" values={triple([d1.avgMeal, d3.avgMeal, d10.avgMeal], 'kcal')} />

            <Row label="Interval" values={[dur(d1.interval), dur(d3.interval), dur(d10.interval)]} divider />
            <Row label="Bottle interval" values={[dur(d1.bottleInterval), dur(d3.bottleInterval), dur(d10.bottleInterval)]} />

            <Row label="Bottles" values={[d1.bottles, d3.bottles, d10.bottles]} divider />
            <Row label="Meals" values={[d1.meals, d3.meals, d10.meals]} />
            <Row label="Feeds" values={[d1.feeds, d3.feeds, d10.feeds]} />
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted dark:text-dark-muted mt-1">
        Days that weren&apos;t tracked are skipped.
      </p>
    </div>
  );
}

type Cells = [React.ReactNode, React.ReactNode, React.ReactNode];

function Row({ label, values, divider = false }: { label: string; values: Cells; divider?: boolean }) {
  return (
    <tr className={`border-t ${divider ? 'border-t-2 border-gray-200 dark:border-dark-muted/40' : 'border-border dark:border-dark-border'}`}>
      <td className="py-1.5 px-2 text-muted dark:text-dark-muted">{label}</td>
      {values.map((v, i) => (
        <td key={i} className="py-1.5 px-2 text-right font-semibold whitespace-nowrap">{v}</td>
      ))}
    </tr>
  );
}
