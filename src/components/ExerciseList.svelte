<script lang="ts">
  import { i18n } from '../lib/i18n';
  import type { Exercise } from '../lib/model';
  import ExerciseRow from './ExerciseRow.svelte';

  let { exercises }: { exercises: Exercise[] } = $props();
  const t = $derived(i18n.t);

  const title = (e: Exercise) => (e.plan ? t.common.workout(e.plan) : t.exercises.noPlan);
  const groups = $derived(
    [...new Set(exercises.map(title))].map((label) => [label, exercises.filter((e) => title(e) === label)] as const),
  );
</script>

<section class="exercises" aria-labelledby="exercises-title">
  <h2 id="exercises-title" class="section-title">{t.exercises.title}</h2>
  <p class="section-note">{t.exercises.note}</p>

  {#each groups as [groupTitle, list] (groupTitle)}
    <h3 class="group">{groupTitle}</h3>
    <ul>
      {#each list as exercise (exercise.id)}
        <ExerciseRow {exercise} />
      {/each}
    </ul>
  {/each}
</section>

<style>
  .exercises {
    margin-top: 2.5rem;
  }

  .group {
    margin: 1.5rem 0 0.25rem;
    color: var(--soft);
    font-size: var(--text-s);
    font-weight: 600;
  }
</style>
