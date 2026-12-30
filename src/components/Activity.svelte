<script lang="ts">
  import { addDays, weekStart } from '../lib/dates';
  import { formatLongDate, formatMonthShort } from '../lib/format';
  import { i18n } from '../lib/i18n';
  import type { Model } from '../lib/model';
  import type { RawData } from '../lib/types';
  import DayDetail from './DayDetail.svelte';

  const MAX_WEEKS = 53;
  const MIN_PITCH = 12;
  const LABEL_WIDTH = 28;

  let {
    model,
    data,
    canEdit = false,
    oneditChange,
  }: {
    model: Model;
    data: RawData;
    canEdit?: boolean;
    oneditChange?: (editing: boolean) => void;
  } = $props();

  let picked = $state<string | null>(null);
  const selected = $derived(picked && model.workoutsByDate.has(picked) ? picked : (model.lastWorkout?.date ?? null));
  const t = $derived(i18n.t);

  // As many weeks as fit the width (a year on wide screens, about six months on a phone).
  let width = $state(0);
  const weeks = $derived(Math.max(8, Math.min(MAX_WEEKS, Math.floor((width - LABEL_WIDTH) / MIN_PITCH))));
  const pitch = $derived(Math.min(18, (width - LABEL_WIDTH) / weeks));
  const first = $derived(addDays(weekStart(model.today), -7 * (weeks - 1)));

  const columns = $derived(
    Array.from({ length: weeks }, (_, c) => {
      const days = Array.from({ length: 7 }, (_, d) => addDays(first, c * 7 + d));
      const firstOfMonth = days.find((day) => day.endsWith('-01'));
      return { days, month: c > 0 && firstOfMonth ? formatMonthShort(firstOfMonth, i18n.lang) : null };
    }),
  );

  const shownCount = $derived(model.workouts.filter((w) => w.date >= first).length);
  const months = $derived(weeks >= 52 ? 12 : Math.round(weeks / 4.35));

  function dayLabel(date: string): string {
    const workouts = model.workoutsByDate.get(date) ?? [];
    const plans = workouts.map((w) => t.common.workout(w.plan)).join(` ${t.common.and} `);
    return `${formatLongDate(date, i18n.lang)}: ${plans}`;
  }
</script>

<div class="activity">
  <div class="calendar" bind:clientWidth={width}>
    {#if width > 0}
      <div
        class="grid"
        role="group"
        aria-label={t.calendar.ariaLabel(months)}
        style:--pitch="{pitch}px"
        style:--weeks={weeks}
      >
        {#each t.calendar.weekdays as label, d (d)}
          <span class="weekday" style:grid-row={d + 2} aria-hidden="true">{label}</span>
        {/each}
        {#each columns as column, c (c)}
          {#if column.month}
            <span class="month" style:grid-column={c + 2} aria-hidden="true">{column.month}</span>
          {/if}
          {#each column.days as day, d (day)}
            {#if day > model.today}
              <span class="cell" style:grid-column={c + 2} style:grid-row={d + 2} aria-hidden="true"></span>
            {:else if model.workoutsByDate.has(day)}
              <button
                type="button"
                class={['cell trained', day === model.today && 'today', day === selected && 'selected']}
                style:grid-column={c + 2}
                style:grid-row={d + 2}
                aria-label={dayLabel(day)}
                aria-pressed={day === selected}
                onclick={() => (picked = day)}
              ></button>
            {:else}
              <span
                class={['cell rest', day === model.today && 'today']}
                style:grid-column={c + 2}
                style:grid-row={d + 2}
                aria-hidden="true"
              ></span>
            {/if}
          {/each}
        {/each}
      </div>
    {/if}
  </div>

  <div class="legend">
    <span class="key"><span class="swatch trained" aria-hidden="true"></span>{t.calendar.legendTrained}</span>
    <span class="key"><span class="swatch rest" aria-hidden="true"></span>{t.calendar.legendRest}</span>
    <span class="key"><span class="swatch now" aria-hidden="true"></span>{t.calendar.legendToday}</span>
    <span class="count">{t.calendar.countInMonths(shownCount, months)}</span>
  </div>

  {#if selected}
    <DayDetail {model} {data} {canEdit} date={selected} onpick={(date: string) => (picked = date)} {oneditChange} />
  {/if}
</div>

<style>
  .calendar {
    margin-top: 0.5rem;
    min-height: calc(1.25rem + 7 * 12px);
  }

  .grid {
    display: grid;
    grid-template-columns: 28px repeat(var(--weeks), var(--pitch));
    grid-template-rows: 1.25rem repeat(7, var(--pitch));
  }

  .weekday,
  .month {
    color: var(--soft);
    font-size: var(--text-xs);
    line-height: var(--pitch);
  }

  .weekday {
    grid-column: 1;
  }

  .month {
    grid-row: 1;
    line-height: 1rem;
    white-space: nowrap;
  }

  .cell {
    position: relative;
    width: var(--pitch);
    height: var(--pitch);
    padding: 0;
    border: 0;
    background: none;
  }

  .cell::before {
    content: '';
    position: absolute;
    inset: 12%;
    border-radius: 50%;
  }

  .rest::before {
    background: var(--dot);
  }

  .trained {
    cursor: pointer;
  }

  .trained::before {
    background: var(--accent);
  }

  .trained:hover::before {
    inset: 4%;
  }

  .today::after,
  .selected::after {
    content: '';
    position: absolute;
    inset: -4%;
    border-radius: 50%;
    border: 2px dotted var(--soft);
  }

  .selected::after {
    border: 2px solid var(--ink);
  }

  .legend {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 1.25rem;
    margin-top: 0.65rem;
    color: var(--soft);
    font-size: var(--text-s);
  }

  .key {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
  }

  .swatch {
    width: 0.625rem;
    height: 0.625rem;
    border-radius: 50%;
  }

  .swatch.trained {
    background: var(--accent);
  }

  .swatch.rest {
    background: var(--dot);
  }

  .swatch.now {
    border: 2px dotted var(--soft);
  }
</style>
