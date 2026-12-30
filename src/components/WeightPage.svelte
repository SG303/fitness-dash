<script lang="ts">
  import { addDays } from '../lib/dates';
  import { formatDayMonth, formatFullDate, formatKg, formatKgChange, formatLongDate, formatTimestamp } from '../lib/format';
  import { i18n } from '../lib/i18n';
  import { WEEKLY_TARGET, WEIGHT_DEFAULT_PERIOD, WEIGHT_PERIODS, weightPeriod, type WeightModel } from '../lib/model';
  import WeightChart from './WeightChart.svelte';

  let { weight, workoutDates }: { weight: WeightModel; workoutDates: string[] | null } = $props();

  let weeks = $state<number | null>(WEIGHT_DEFAULT_PERIOD);
  const t = $derived(i18n.t);

  const period = $derived(weightPeriod(weight, weeks, workoutDates));
  const latest = $derived(weight.days[weight.days.length - 1] ?? null);
  const lastMeasurement = $derived(weight.measurements[weight.measurements.length - 1] ?? null);
  const rows = $derived([...period.rows].reverse().filter((r) => r.measurements > 0 || r.workouts));

  /** Day and month; dates of another year also name the year. */
  const day = (date: string) =>
    date.slice(0, 4) === weight.today.slice(0, 4) ? formatDayMonth(date, i18n.lang) : formatFullDate(date, i18n.lang);
  const label = (w: number | null) =>
    w === null ? t.weight.periodAll : w === 52 ? t.weight.periodYear : t.weight.periodWeeks(w);
  const range = (start: string) => t.common.range(day(start), day(addDays(start, 6)));
</script>

<section aria-labelledby="weight-title">
  <h1 id="weight-title" class="headline" tabindex="-1">{t.weight.title}</h1>
  {#if latest && lastMeasurement}
    <p class="subline">
      {t.weight.subline(weight.measurements.length, formatLongDate(lastMeasurement.date, i18n.lang))}
    </p>

    <div class="period" role="group" aria-label={t.weight.periodLabel}>
      {#each WEIGHT_PERIODS as w (w)}
        <button type="button" aria-pressed={weeks === w} onclick={() => (weeks = w)}>{label(w)}</button>
      {/each}
    </div>

    <dl class="numbers">
      <div class="number">
        <dt>{t.weight.trend}</dt>
        <dd><span class="figure">{formatKg(latest.trend, i18n.lang)}</span><span class="unit">{t.units.kg}</span></dd>
      </div>
      <div class="number">
        <dt>{period.change === null ? t.weight.change : t.weight.since(day(period.days[0].date))}</dt>
        <dd>
          {#if period.change === null}
            <span class="figure">–</span>
          {:else}
            <span class="figure">{formatKgChange(period.change, i18n.lang)}</span><span class="unit">{t.units.kg}</span>
          {/if}
        </dd>
      </div>
      <div class="number">
        <dt>{t.weight.latest}</dt>
        <dd><span class="figure">{formatKg(lastMeasurement.weight, i18n.lang)}</span><span class="unit">{t.units.kg}</span></dd>
      </div>
    </dl>

    {#if period.days.length > 0}
      <WeightChart {period} />
      <p class="section-note legend">
        {t.weight.legendBase}
        {#if workoutDates} {t.weight.legendWorkouts(WEEKLY_TARGET)}{/if}
      </p>
    {:else}
      <p class="empty">{t.weight.emptyPeriod}</p>
    {/if}

    {#if rows.length > 0}
      <section class="weeks" aria-labelledby="weeks-title">
        <h2 id="weeks-title" class="section-title">{t.weight.weeksTitle}</h2>
        <table class="data-table">
          <thead>
            <tr>
              <th>{t.weight.colWeek}</th>
              <th class="num">{t.weight.colAvgWeight}</th>
              <th class="num">{t.weight.colMeasurements}</th>
              {#if workoutDates}<th class="num">{t.weight.colWorkouts}</th>{/if}
            </tr>
          </thead>
          <tbody>
            {#each rows as r (r.start)}
              <tr>
                <td>{t.common.week(r.week)}<span class="range">{range(r.start)}</span></td>
                <td class="num">{r.average === null ? '–' : `${formatKg(r.average, i18n.lang)} ${t.units.kg}`}</td>
                <td class="num">{r.measurements}</td>
                {#if workoutDates}<td class="num">{r.workouts ?? '–'}</td>{/if}
              </tr>
            {/each}
          </tbody>
        </table>
      </section>
    {/if}
  {:else}
    <p class="subline">{t.weight.noData}</p>
  {/if}

  <p class="source">
    {t.weight.syncSource(weight.updatedAt ? formatTimestamp(weight.updatedAt, weight.timeZone, i18n.lang) : t.weight.syncUnknown)}
    <a href="/withings/">{t.weight.checkConnection}</a>
  </p>
</section>

<style>
  .numbers {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    margin-top: 1.75rem;
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
  }

  .number {
    display: flex;
    flex-direction: column-reverse;
    justify-content: flex-end;
    gap: 0.25rem;
    min-width: 0;
    padding: 0.875rem 0.5rem 1rem;
  }

  .number:first-child {
    padding-left: 0;
  }

  .number + .number {
    border-left: 1px solid var(--line);
  }

  dt {
    color: var(--soft);
    font-size: var(--text-s);
    line-height: 1.3;
  }

  dd .figure {
    font-size: clamp(1.15rem, 5.5vw, var(--step-3));
    line-height: 1;
  }

  .number:first-child .figure {
    color: var(--accent);
  }

  .unit {
    margin-left: 0.2em;
    color: var(--soft);
    font-size: var(--text-s);
    font-weight: 500;
  }

  .weeks {
    margin-top: 2.5rem;
  }

  .legend {
    margin-top: 0.75rem;
  }

  .empty {
    margin-top: 1.5rem;
    padding: 0.75rem 1rem;
    border-left: 3px solid var(--line-strong);
    background: var(--surface);
    color: var(--soft);
    font-size: var(--text-s);
  }

  .range {
    display: block;
    color: var(--soft);
    font-size: var(--text-xs);
  }

  .source {
    margin-top: 2rem;
    color: var(--soft);
    font-size: var(--text-s);
  }

  .source a {
    color: var(--soft);
    text-decoration-color: var(--soft);
    text-underline-offset: 4px;
  }

  @media (max-width: 24rem) {
    .weeks :global(.data-table) {
      font-size: var(--text-xs);
    }

    .weeks :global(.data-table th),
    .weeks :global(.data-table td) {
      padding-right: 0.3rem;
    }
  }
</style>
