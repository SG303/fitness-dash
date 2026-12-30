<script lang="ts">
  import { formatLongDate, formatMinutes, formatValue, formatWhole, localizeSets } from '../lib/format';
  import { i18n } from '../lib/i18n';
  import { exerciseName, type Model } from '../lib/model';
  import type { RawData } from '../lib/types';
  import WorkoutEdit from './WorkoutEdit.svelte';

  let {
    model,
    data,
    canEdit = false,
    date,
    onpick,
    oneditChange,
  }: {
    model: Model;
    data: RawData;
    canEdit?: boolean;
    date: string;
    onpick: (date: string) => void;
    oneditChange?: (editing: boolean) => void;
  } = $props();

  /** The workout whose corrections are open. */
  let editing = $state<string | null>(null);

  $effect(() => {
    oneditChange?.(editing !== null);
    return () => oneditChange?.(false);
  });

  const t = $derived(i18n.t);
  const dates = $derived([...model.workoutsByDate.keys()]);
  const index = $derived(dates.indexOf(date));
  const previous = $derived(dates[index - 1] ?? null);
  const next = $derived(dates[index + 1] ?? null);
  const workouts = $derived(model.workoutsByDate.get(date) ?? []);
  const exercises = $derived(new Map(model.exercises.map((e) => [e.id, e])));

  function pointFor(exerciseId: string, workoutId: string) {
    const exercise = exercises.get(exerciseId);
    const point = exercise?.points.find((p) => p.workoutId === workoutId);
    return exercise && point ? { unit: exercise.unit, point } : null;
  }
</script>

<div class="day">
  <div class="head">
    <button type="button" class="step" disabled={!previous} onclick={() => previous && onpick(previous)} aria-label={t.calendar.prevWorkout}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5" /></svg>
    </button>
    <h2 class="date" aria-live="polite">
      {formatLongDate(date, i18n.lang)}
      <span class="plans">{workouts.map((w) => t.common.workout(w.plan)).join(', ')}</span>
    </h2>
    <button type="button" class="step" disabled={!next} onclick={() => next && onpick(next)} aria-label={t.calendar.nextWorkout}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5" /></svg>
    </button>
  </div>

  {#each workouts as workout (workout.id)}
    <ul class="entries">
      {#each workout.entries as entry (entry.entry_id)}
        <li>
          <span class="name">{exerciseName(entry.exercise_id, entry.exercise_name, model.names)}</span>
          <span class="sets">{localizeSets(pointFor(entry.exercise_id, workout.id)?.point.sets ?? '', i18n.lang)}</span>
          <span class="value figure">
            {#if pointFor(entry.exercise_id, workout.id)?.point.record}
              <span class="record" aria-hidden="true">▲</span>
              <span class="visually-hidden">{t.calendar.newRecordSr}</span>
            {/if}
            {#if pointFor(entry.exercise_id, workout.id)}
              {formatValue(pointFor(entry.exercise_id, workout.id)!.point.value, pointFor(entry.exercise_id, workout.id)!.unit, i18n.lang)}
            {/if}
          </span>
        </li>
      {/each}
      {#each workout.skipped as entry (entry.entry_id)}
        <li class="skipped">
          <span class="name">{exerciseName(entry.exercise_id, entry.exercise_name, model.names)}</span>
          <span class="sets">{t.calendar.skipped}</span>
        </li>
      {/each}
    </ul>
    {#if workout.duration !== null || workout.volume > 0}
      <p class="total">
        {#if workout.duration !== null}<span>{t.calendar.duration(formatMinutes(workout.duration, i18n.lang))}</span>{/if}
        {#if workout.volume > 0}<span class="volume">{t.calendar.volume(formatWhole(workout.volume, i18n.lang))}</span>{/if}
      </p>
    {/if}
    {#if canEdit}
      {#if editing === workout.id}
        <WorkoutEdit {workout} {data} {model} />
        <button type="button" class="edit-toggle" onclick={() => (editing = null)}>{t.common.done}</button>
      {:else}
        <button type="button" class="edit-toggle" onclick={() => (editing = workout.id)}>{t.common.edit}</button>
      {/if}
    {/if}
  {/each}
</div>

<style>
  .day {
    margin-top: 1.25rem;
    padding: 1rem 1rem 1.125rem;
    border-radius: var(--radius-m);
    background: var(--surface);
  }

  .head {
    display: grid;
    grid-template-columns: 2.5rem 1fr 2.5rem;
    align-items: center;
    gap: 0.5rem;
    margin: -0.25rem -0.25rem 0.75rem;
  }

  .date {
    font-size: var(--text-m);
    font-weight: 600;
    line-height: 1.3;
    text-align: center;
  }

  .plans {
    display: block;
    color: var(--soft);
    font-size: var(--text-s);
    font-weight: 400;
  }

  .step {
    display: grid;
    place-items: center;
    width: 2.5rem;
    height: 2.5rem;
    border: 0;
    border-radius: 50%;
    background: transparent;
    cursor: pointer;
  }

  .step:hover:not(:disabled) {
    background: var(--bg);
  }

  .step:disabled {
    opacity: 0.3;
    cursor: default;
  }

  .step svg {
    width: 1rem;
    height: 1rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .entries li {
    display: grid;
    grid-template-columns: 1fr auto 5.5rem;
    gap: 0.75rem;
    align-items: baseline;
    padding: 0.45rem 0;
    border-top: 1px solid var(--line);
    font-size: var(--text-s);
  }

  .name {
    font-weight: 500;
    font-size: var(--text-m);
  }

  .sets {
    color: var(--soft);
    font-variant-numeric: tabular-nums;
  }

  .value {
    font-size: var(--text-l);
    text-align: right;
    white-space: nowrap;
  }

  .record {
    color: var(--accent);
    font-size: 0.75em;
  }

  .skipped .name {
    color: var(--soft);
    font-weight: 400;
    text-decoration: line-through;
    text-decoration-color: var(--line-strong);
  }

  .total {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1rem;
    margin-top: 0.5rem;
    padding-top: 0.6rem;
    border-top: 1px solid var(--line);
    color: var(--soft);
    font-size: var(--text-s);
    font-variant-numeric: tabular-nums;
  }

  .volume {
    margin-left: auto;
  }

  .edit-toggle {
    min-height: 2.5rem;
    margin-top: 0.5rem;
    padding: 0;
    border: 0;
    background: none;
    color: var(--soft);
    font-size: var(--text-s);
    text-decoration: underline;
    text-decoration-color: var(--soft);
    text-underline-offset: 4px;
    cursor: pointer;
  }
</style>
