<script lang="ts">
  import { slide } from 'svelte/transition';
  import { formatChange, formatDayMonth, formatFullDate, formatNumber, formatValue, localizeSets, unitLabel } from '../lib/format';
  import { i18n } from '../lib/i18n';
  import { STALL_SESSIONS, type Exercise } from '../lib/model';
  import ExerciseChart from './ExerciseChart.svelte';
  import Sparkline from './Sparkline.svelte';

  let { exercise }: { exercise: Exercise } = $props();
  let open = $state(false);
  const t = $derived(i18n.t);

  const first = $derived(exercise.points[0]);
  const progress = $derived(
    exercise.points.length > 1
      ? t.exercises.since(formatChange(exercise.change, exercise.unit, i18n.lang), formatDayMonth(first.date, i18n.lang))
      : t.exercises.firstOn(formatDayMonth(first.date, i18n.lang)),
  );
  const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
</script>

<li class={['row', open && 'open']}>
  <button type="button" class="summary" aria-expanded={open} aria-controls="detail-{exercise.id}" onclick={() => (open = !open)}>
    <span class="text">
      <span class="name">{exercise.name}</span>
      <span class="meta">{localizeSets(exercise.latest.sets, i18n.lang)}, {progress}</span>
      {#if exercise.latest.record || exercise.stalled}
        <span class="tags">
          {#if exercise.latest.record}
            <span class="tag"><span class="icon up" aria-hidden="true">▲</span>{t.exercises.newRecord}</span>
          {/if}
          {#if exercise.stalled}
            <span class="tag"><span class="icon flat" aria-hidden="true">=</span>{t.exercises.stalled(STALL_SESSIONS)}</span>
          {/if}
        </span>
      {/if}
    </span>
    <Sparkline points={exercise.points} />
    <span class="value figure">{formatNumber(exercise.latest.value, i18n.lang)}<span class="unit">{unitLabel(exercise.unit, i18n.lang)}</span></span>
  </button>

  {#if open}
    <div id="detail-{exercise.id}" class="detail" transition:slide={{ duration: reduceMotion ? 0 : 220 }}>
      {#if exercise.comment}
        <p class="note">{exercise.comment}</p>
      {/if}
      {#if exercise.points.length > 1}
        <ExerciseChart {exercise} />
        <p class="hint">{t.exercises.recordHint}</p>
      {:else}
        <p class="hint">{t.exercises.secondWorkoutHint}</p>
      {/if}
      <details class="table-toggle">
        <summary>{t.exercises.allAsTable(exercise.points.length)}</summary>
        <table class="data-table">
          <thead>
            <tr>
              <th>{t.exercises.colDate}</th>
              <th>{t.exercises.colSets}</th>
              <th class="num">{t.exercises.colBest}</th>
            </tr>
          </thead>
          <tbody>
            {#each [...exercise.points].reverse() as p (p.workoutId)}
              <tr>
                <td>{formatFullDate(p.date, i18n.lang)}</td>
                <td>{localizeSets(p.sets, i18n.lang)}</td>
                <td class="num">{p.record ? '▲ ' : ''}{formatValue(p.value, exercise.unit, i18n.lang)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </details>
    </div>
  {/if}
</li>

<style>
  .row {
    border-top: 1px solid var(--line);
  }

  .row:last-child {
    border-bottom: 1px solid var(--line);
  }

  .summary {
    display: grid;
    grid-template-columns: 1fr auto 4.75rem;
    gap: 0.875rem;
    align-items: center;
    width: 100%;
    padding: 0.875rem 0;
    border: 0;
    background: none;
    text-align: left;
    cursor: pointer;
  }

  .text {
    display: grid;
    gap: 0.15rem;
    min-width: 0;
  }

  .name {
    font-weight: 500;
    line-height: 1.3;
  }

  .meta {
    color: var(--soft);
    font-size: var(--text-s);
  }

  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 0.75rem;
    margin-top: 0.2rem;
    font-size: var(--text-s);
  }

  .tag {
    display: inline-flex;
    align-items: baseline;
    gap: 0.25rem;
    color: var(--soft);
  }

  .icon {
    font-size: 0.75em;
    font-weight: 700;
  }

  .up {
    color: var(--accent);
  }

  .flat {
    color: var(--warn);
  }

  .value {
    font-size: var(--text-h2);
    line-height: 1;
    text-align: right;
    white-space: nowrap;
  }

  .unit {
    margin-left: 0.15em;
    color: var(--soft);
    font-size: 0.6em;
    font-weight: 500;
  }

  .detail {
    padding-bottom: 1.25rem;
  }

  .note {
    margin-bottom: 0.75rem;
    padding: 0.35rem 0.6rem;
    border-left: 2px solid var(--accent);
    background: var(--surface);
    color: var(--soft);
    font-size: var(--text-s);
  }

  .hint {
    margin-top: 0.5rem;
    color: var(--soft);
    font-size: var(--text-s);
  }
</style>
