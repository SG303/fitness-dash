<script lang="ts">
  import { ChevronDown, ChevronRight } from '@lucide/svelte';
  import { addDays } from '../lib/dates';
  import {
    formatDayMonth,
    formatKg,
    formatKgChange,
    formatMinutes,
    formatMonth,
    formatWhole,
  } from '../lib/format';
  import { i18n } from '../lib/i18n';
  import {
    MUSCLE_PERIODS,
    WEIGHT_TEASER_WEEKS,
    leastTrained,
    weightPeriod,
    type Model,
    type WeightModel,
  } from '../lib/model';
  import type { RawData } from '../lib/types';
  import Activity from './Activity.svelte';
  import ExerciseList from './ExerciseList.svelte';
  import NextWorkout from './NextWorkout.svelte';
  import WeeklyVolume from './WeeklyVolume.svelte';

  let {
    model,
    data,
    weight,
    canLog,
    action,
    mapHref,
    weightHref,
    oneditChange,
  }: {
    model: Model;
    data: RawData;
    weight: WeightModel | null;
    canLog: boolean;
    action: { label: string; onclick: () => void } | null;
    mapHref: string;
    weightHref: string;
    oneditChange?: (editing: boolean) => void;
  } = $props();

  let openNext = $state(false);
  let openCalendar = $state(false);
  let openVolume = $state(false);

  const t = $derived(i18n.t);
  const hasWeight = $derived((weight?.days.length ?? 0) > 0);

  const statusLine = $derived.by(() => {
    const last = model.lastWorkout;
    const days = model.daysSinceLast;
    const parts: string[] = [];
    if (last && days !== null) {
      const plan = t.common.workout(last.plan);
      if (days === 0) parts.push(t.start.lastToday(plan));
      else if (days === 1) parts.push(t.start.lastYesterday(plan));
      else parts.push(t.start.lastDaysAgo(formatWhole(days), plan));
    } else {
      parts.push(t.start.noWorkoutsStatus);
    }
    if (model.next) parts.push(t.start.nextShort(model.next.plan));
    return parts.join(' · ');
  });

  const nextSummary = $derived.by(() => {
    if (!model.next) return '';
    const noted = model.next.items.filter((i) => i.comment);
    return t.start.nextRowSummary(model.next.items.length, noted[0]?.name ?? null, noted.length);
  });

  // Compact 14-day mini activity strip shown inside the calm calendar row.
  const miniDays = $derived(
    Array.from({ length: 14 }, (_, i) => {
      const date = addDays(model.today, i - 13);
      return {
        date,
        trained: model.workoutsByDate.has(date),
        today: date === model.today,
      };
    }),
  );

  const calendarCount = $derived(
    model.workouts.filter((w) => w.date >= addDays(model.today, -365)).length,
  );

  const leastNames = $derived(
    leastTrained(model)
      .map((m) => t.muscles.names[m.id].name)
      .join(', '),
  );

  const weightInfo = $derived.by(() => {
    if (!weight || weight.days.length === 0) return null;
    const latest = weight.days[weight.days.length - 1];
    const period = weightPeriod(weight, WEIGHT_TEASER_WEEKS, null);
    const sub =
      period.change === null
        ? t.start.weightRowFew(WEIGHT_TEASER_WEEKS)
        : t.start.weightRowChange(formatKgChange(period.change), WEIGHT_TEASER_WEEKS);
    return { value: `${formatKg(latest.trend)} ${t.units.kg}`, sub };
  });
</script>

<h1 class="visually-hidden">{t.appName}</h1>

<section class="hero" aria-label={t.start.statusRegion}>
  <div class="hero-fig">
    <strong class="figure">{formatWhole(model.weekStreak)}</strong>
    <span>{t.start.streakUnit(model.weekStreak)}</span>
  </div>
  <p class="hero-sub">{statusLine}</p>

  {#if action}
    <div class="cta">
      <button type="button" class="primary" onclick={action.onclick}>{action.label}</button>
    </div>
  {/if}
</section>

{#if model.workouts.length > 0}
  <dl class="strip" aria-label={t.start.statsRegion}>
    <div class="metric">
      <dt>{formatMonth(model.today)}</dt>
      <dd>{t.common.workouts(model.monthWorkouts)}</dd>
    </div>
    <div class="metric">
      <dt>{t.start.thisWeek}</dt>
      <dd>{formatWhole(model.weekVolume)} {t.units.kg}</dd>
    </div>
    <div class="metric">
      <dt>{t.start.avgDuration}</dt>
      <dd>{model.averageDuration === null ? '–' : `${formatMinutes(model.averageDuration)} min`}</dd>
    </div>
  </dl>

  <div class="rows">
    {#if model.next}
      <div class="topic">
        <button
          type="button"
          class="row"
          aria-expanded={openNext}
          aria-controls="panel-next"
          onclick={() => (openNext = !openNext)}
        >
          <span class="text">
            <strong>{t.start.nextRowTitle(model.next.plan)}</strong>
            <small>{nextSummary}</small>
          </span>
          {#if openNext}
            <ChevronDown size={18} strokeWidth={1.75} class="chev" aria-hidden="true" />
          {:else}
            <ChevronRight size={18} strokeWidth={1.75} class="chev" aria-hidden="true" />
          {/if}
        </button>
        {#if openNext}
          <div id="panel-next" class="panel">
            <NextWorkout next={model.next} />
          </div>
        {/if}
      </div>
    {/if}

    <div class="topic">
      <button
        type="button"
        class="row"
        aria-expanded={openCalendar}
        aria-controls="panel-calendar"
        onclick={() => (openCalendar = !openCalendar)}
      >
        <span class="text">
          <strong>{t.start.calendarRowTitle}</strong>
          <small>
            {t.start.calendarRowSummary(
              calendarCount,
              12,
              model.lastWorkout ? formatDayMonth(model.lastWorkout.date) : null,
            )}
          </small>
          <span class="minidots" aria-hidden="true">
            {#each miniDays as d (d.date)}
              <i class={[d.trained && 'on', d.today && 'now']}></i>
            {/each}
          </span>
        </span>
        {#if openCalendar}
          <ChevronDown size={18} strokeWidth={1.75} class="chev" aria-hidden="true" />
        {:else}
          <ChevronRight size={18} strokeWidth={1.75} class="chev" aria-hidden="true" />
        {/if}
      </button>
      {#if openCalendar}
        <div id="panel-calendar" class="panel">
          <Activity {model} {data} canEdit={canLog} {oneditChange} />
        </div>
      {/if}
    </div>

    <a class="row link-row" href={mapHref}>
      <span class="text">
        <strong>{t.start.muscleRowTitle}</strong>
        <small>{t.start.muscleRowSummary(MUSCLE_PERIODS[0], leastNames)}</small>
      </span>
      <ChevronRight size={18} strokeWidth={1.75} class="chev" aria-hidden="true" />
    </a>

    {#if hasWeight && weightInfo}
      <a class="row link-row" href={weightHref}>
        <span class="text">
          <strong>{t.start.weightRowTitle}</strong>
          <small>{weightInfo.sub}</small>
        </span>
        <span class="val">{weightInfo.value}</span>
        <ChevronRight size={18} strokeWidth={1.75} class="chev" aria-hidden="true" />
      </a>
    {/if}

    <div class="topic">
      <button
        type="button"
        class="row"
        aria-expanded={openVolume}
        aria-controls="panel-volume"
        onclick={() => (openVolume = !openVolume)}
      >
        <span class="text">
          <strong>{t.start.volumeRowTitle}</strong>
          <small>{t.start.volumeRowSummary(model.weeks.length, model.exercises.length)}</small>
        </span>
        {#if openVolume}
          <ChevronDown size={18} strokeWidth={1.75} class="chev" aria-hidden="true" />
        {:else}
          <ChevronRight size={18} strokeWidth={1.75} class="chev" aria-hidden="true" />
        {/if}
      </button>
      {#if openVolume}
        <div id="panel-volume" class="panel">
          <WeeklyVolume weeks={model.weeks} />
          <ExerciseList exercises={model.exercises} />
        </div>
      {/if}
    </div>
  </div>
{:else}
  <p class="empty">{t.start.empty}</p>
  {#if hasWeight && weightInfo}
    <div class="rows">
      <a class="row link-row" href={weightHref}>
        <span class="text">
          <strong>{t.start.weightRowTitle}</strong>
          <small>{weightInfo.sub}</small>
        </span>
        <span class="val">{weightInfo.value}</span>
        <ChevronRight size={18} strokeWidth={1.75} class="chev" aria-hidden="true" />
      </a>
    </div>
  {/if}
{/if}

<style>
  .hero {
    margin-top: 1.5rem;
  }

  .hero-fig {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 0.4rem 0.85rem;
  }

  .hero-fig strong {
    font-size: clamp(4.25rem, 18vw, 5.75rem);
    line-height: 0.92;
    letter-spacing: -0.07em;
    color: var(--accent);
  }

  .hero-fig span {
    font-size: clamp(1.15rem, 4.5vw, 1.5rem);
    color: var(--soft);
    letter-spacing: -0.03em;
  }

  .hero-sub {
    margin-top: 0.75rem;
    color: var(--soft);
    font-size: var(--text-s);
  }

  .cta {
    margin-top: 1.5rem;
  }

  .primary {
    width: 100%;
    min-height: 3.25rem;
    padding: 0 1.25rem;
    border: 0;
    border-radius: var(--radius-m);
    background: var(--fill);
    color: var(--fill-on);
    font-size: var(--text-m);
    font-weight: 600;
    cursor: pointer;
  }

  .strip {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem 1.5rem;
    margin-top: 1.5rem;
    padding-bottom: 1.25rem;
    border-bottom: 1px solid var(--line);
    font-variant-numeric: tabular-nums;
  }

  .metric {
    display: grid;
    gap: 0.1rem;
  }

  .metric dt {
    color: var(--soft);
    font-size: var(--text-xs);
  }

  .metric dd {
    font-size: var(--text-m);
    font-weight: 600;
  }

  .rows {
    margin-top: 0.75rem;
    display: grid;
  }

  .topic {
    display: grid;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 0.85rem;
    width: 100%;
    min-height: 3.75rem;
    padding: 0.65rem 0;
    border: 0;
    background: none;
    color: var(--ink);
    text-align: left;
    text-decoration: none;
    cursor: pointer;
  }

  .row .text {
    min-width: 0;
    flex: 1;
    display: grid;
    gap: 0.15rem;
  }

  .row strong {
    font-size: var(--text-m);
    font-weight: 500;
    color: var(--ink);
  }

  .row small {
    font-size: var(--text-s);
    color: var(--soft);
  }

  .row .val {
    color: var(--soft);
    font-size: var(--text-s);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .row :global(.chev) {
    color: var(--soft);
    flex: none;
  }

  .row:hover strong {
    color: var(--ink);
  }

  .row:hover :global(.chev) {
    color: var(--ink);
  }

  .minidots {
    display: flex;
    gap: 4px;
    align-items: center;
    margin-top: 0.35rem;
  }

  .minidots i {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--surface-2);
  }

  .minidots i.on {
    background: var(--accent);
  }

  .minidots i.now {
    box-shadow: 0 0 0 1.5px var(--line-strong);
  }

  .panel {
    padding: 0.25rem 0 1.5rem;
    border-bottom: 1px solid var(--line);
  }

  .empty {
    margin: 2rem 0;
    padding: 0.75rem 1rem;
    border-left: 3px solid var(--accent);
    border-radius: 0 var(--radius-s) var(--radius-s) 0;
    background: var(--surface);
    color: var(--soft);
    font-size: var(--text-s);
  }

  @media (min-width: 900px) {
    .hero {
      margin-top: 2rem;
    }

    .hero-fig strong {
      font-size: 8.5rem;
    }

    .hero-fig span {
      font-size: 1.75rem;
    }

    .primary {
      width: auto;
      min-width: 15rem;
    }
  }
</style>
