<script lang="ts">
  import { record } from '../lib/device.svelte';
  import { i18n } from '../lib/i18n';
  import { nameOf as displayName, type Model } from '../lib/model';
  import { MAX_PLAN_EXERCISES, MAX_PLAN_SETS } from '../lib/records';
  import { knownExercises, nextPlanKey, planRecord, slugFor, storeDerivedPlans } from '../lib/training';
  import type { Measurement, RawData, RawPlanExercise } from '../lib/types';

  let { data, model }: { data: RawData; model: Model } = $props();

  const MEASUREMENTS: Measurement[] = ['reps_weight', 'reps', 'duration'];

  /** Unsaved edits per plan key; a plan without edits shows the stored one. */
  let edits = $state<Record<string, RawPlanExercise[]>>({});
  let message = $state<string | null>(null);
  let adding = $state<string | null>(null);
  let pick = $state('');
  let newName = $state('');
  let newMeasurement = $state<Measurement>('reps_weight');
  let confirmRemove = $state<string | null>(null);
  let saving = $state(false);

  const t = $derived(i18n.t);
  const keys = $derived(model.rotation);
  const known = $derived(knownExercises(data, model.names));
  const exercisesOf = (key: string) => edits[key] ?? model.plans[key]?.exercises ?? [];
  const availableFor = (key: string) => known.filter((k) => !exercisesOf(key).some((e) => e.exercise_id === k.exercise_id));
  const nameOf = (e: RawPlanExercise) => e.name ?? displayName(model, e.exercise_id);

  function change(key: string, exercises: RawPlanExercise[]) {
    edits = { ...edits, [key]: exercises };
  }

  function move(key: string, i: number, by: number) {
    const list = [...exercisesOf(key)];
    const [item] = list.splice(i, 1);
    list.splice(i + by, 0, item);
    change(key, list);
  }

  function update(key: string, i: number, patch: Partial<RawPlanExercise>) {
    change(key, exercisesOf(key).map((e, j) => (j === i ? { ...e, ...patch } : e)));
  }

  async function send(key: string, exercises: RawPlanExercise[], removed: boolean, done: string) {
    if (saving) return;
    saving = true;
    try {
      const now = new Date();
      await record([
        ...storeDerivedPlans(data, model.plans, now).filter((r) => r.plan !== key),
        planRecord(key, exercises, removed, model.plans[key]?.updated_at, now),
      ]);
      const { [key]: _dropped, ...rest } = edits;
      void _dropped;
      edits = rest;
      message = done;
    } catch {
      message = t.plans.saveFailed;
    } finally {
      saving = false;
    }
  }

  function addPicked(key: string) {
    const exercise = known.find((k) => k.exercise_id === pick);
    if (!exercise) return;
    change(key, [...exercisesOf(key), { ...exercise, name: null }]);
    pick = '';
    adding = null;
  }

  function addNew(key: string) {
    const name = newName.trim();
    if (!name) return;
    const taken = new Set([...known.map((k) => k.exercise_id), ...keys.flatMap((k) => exercisesOf(k).map((e) => e.exercise_id))]);
    change(key, [...exercisesOf(key), { exercise_id: slugFor(name, taken), name, measurement: newMeasurement, sets: 3 }]);
    newName = '';
    adding = null;
  }

  function addPlan() {
    const key = nextPlanKey(Object.keys(model.plans));
    if (key) void send(key, [], false, t.plans.addedPlan(key));
  }
</script>

<section class="plans" aria-labelledby="plans-title">
  <h1 id="plans-title" class="headline" tabindex="-1">{t.plans.title}</h1>
  <p class="subline">{t.plans.subline(t.plans.rotationWrap(keys))}</p>
  {#if message}<p class="message" role="status">{message}</p>{/if}

  {#each keys as key (key)}
    <section class="plan" aria-labelledby="plan-{key}">
      <div class="plan-head">
        <h2 id="plan-{key}" class="section-title">{t.common.workout(key)}</h2>
        {#if confirmRemove === key}
          <span class="confirm">
            <button
              type="button"
              class="danger"
              disabled={saving}
              onclick={() => void send(key, model.plans[key].exercises, true, t.plans.removedPlan(key)).then(() => (confirmRemove = null))}
            >
              {t.common.remove}
            </button>
            <button type="button" class="link" onclick={() => (confirmRemove = null)}>{t.common.cancel}</button>
          </span>
        {:else}
          <button type="button" class="link" onclick={() => (confirmRemove = key)}>{t.plans.removePlan}</button>
        {/if}
      </div>

      <ol class="list">
        {#each exercisesOf(key) as e, i (e.exercise_id)}
          <li>
            <span class="index figure" aria-hidden="true">{i + 1}</span>
            <div class="fields">
              <label class="visually-hidden" for="name-{key}-{i}">{t.plans.nameLabel}</label>
              <input
                id="name-{key}-{i}"
                maxlength="80"
                value={nameOf(e)}
                onchange={(ev) => update(key, i, { name: ev.currentTarget.value.trim() || null })}
              />
              <p class="meta">
                {t.measurements[e.measurement]},
                <label>
                  {t.plans.setsLabel}
                  <select value={e.sets} onchange={(ev) => update(key, i, { sets: Number(ev.currentTarget.value) })}>
                    {#each Array.from({ length: MAX_PLAN_SETS }, (_, n) => n + 1) as n (n)}
                      <option value={n}>{n}</option>
                    {/each}
                  </select>
                </label>
              </p>
            </div>
            <div class="tools">
              <button type="button" class="icon" disabled={i === 0} onclick={() => move(key, i, -1)} aria-label={t.plans.moveUp(nameOf(e))}>
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4" /></svg>
              </button>
              <button
                type="button"
                class="icon"
                disabled={i === exercisesOf(key).length - 1}
                onclick={() => move(key, i, 1)}
                aria-label={t.plans.moveDown(nameOf(e))}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
              </button>
              <button
                type="button"
                class="icon"
                onclick={() => change(key, exercisesOf(key).filter((_, j) => j !== i))}
                aria-label={t.plans.removeExercise(nameOf(e))}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg>
              </button>
            </div>
          </li>
        {/each}
      </ol>
      {#if exercisesOf(key).length === 0}<p class="message">{t.plans.noExercises}</p>{/if}

      {#if adding === key}
        <div class="add" role="group" aria-label={t.plans.addGroupAria(key)}>
          {#if availableFor(key).length > 0}
            <label class="what" for="pick-{key}">{t.training.knownExercise}</label>
            <div class="inline">
              <select id="pick-{key}" bind:value={pick}>
                <option value="">{t.training.choosePlaceholder}</option>
                {#each availableFor(key) as k (k.exercise_id)}
                  <option value={k.exercise_id}>{displayName(model, k.exercise_id)}</option>
                {/each}
              </select>
              <button type="button" class="quiet" disabled={!pick} onclick={() => addPicked(key)}>{t.common.add}</button>
            </div>
          {/if}
          <label class="what" for="new-{key}">{t.training.orNewExercise}</label>
          <input id="new-{key}" maxlength="80" placeholder={t.training.namePlaceholder} bind:value={newName} />
          <fieldset class="measure">
            <legend class="what">{t.training.measuredIn}</legend>
            {#each MEASUREMENTS as value (value)}
              <label><input type="radio" name="measurement-{key}" {value} bind:group={newMeasurement} /> {t.measurements[value]}</label>
            {/each}
          </fieldset>
          <div class="actions">
            <button type="button" class="quiet" disabled={!newName.trim()} onclick={() => addNew(key)}>{t.training.addNewBtn}</button>
            <button type="button" class="link" onclick={() => (adding = null)}>{t.common.cancel}</button>
          </div>
        </div>
      {:else if exercisesOf(key).length < MAX_PLAN_EXERCISES}
        <button type="button" class="quiet add-button" onclick={() => (adding = key)}>{t.plans.addExerciseBtn}</button>
      {/if}

      {#if edits[key]}
        <div class="actions">
          <button type="button" class="primary" disabled={saving} onclick={() => send(key, exercisesOf(key), false, t.plans.savedPlan(key))}>
            {t.plans.savePlanBtn(key)}
          </button>
          <button type="button" class="link" disabled={saving} onclick={() => change(key, model.plans[key]?.exercises ?? [])}>{t.plans.discardChanges}</button>
        </div>
      {/if}
    </section>
  {/each}

  {#if nextPlanKey(Object.keys(model.plans))}
    <button type="button" class="quiet new-plan" disabled={saving} onclick={addPlan}>{t.plans.addPlanBtn(nextPlanKey(Object.keys(model.plans))!)}</button>
  {/if}
</section>

<style>
  .message {
    margin-top: 1rem;
    color: var(--soft);
    font-size: var(--text-s);
  }

  .plan {
    margin-top: 2.5rem;
  }

  .plan-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
  }

  .list {
    margin-top: 0.75rem;
  }

  .list li {
    display: grid;
    grid-template-columns: 1.75rem 1fr auto;
    gap: 0.5rem;
    align-items: start;
    padding: 0.6rem 0;
    border-top: 1px solid var(--line);
  }

  .list li:last-child {
    border-bottom: 1px solid var(--line);
  }

  .index {
    padding-top: 0.5rem;
    color: var(--soft);
    font-size: var(--text-l);
  }

  .fields {
    display: grid;
    gap: 0.25rem;
    min-width: 0;
  }

  .meta {
    color: var(--soft);
    font-size: var(--text-s);
  }

  .meta select {
    min-height: 2rem;
    margin-left: 0.25rem;
  }

  .tools {
    display: flex;
    gap: 0.1rem;
  }

  input:not([type='radio']),
  select {
    min-width: 0;
    min-height: var(--control);
    padding: 0 0.6rem;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-s);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
  }

  .fields input {
    font-weight: 500;
  }

  button {
    min-height: var(--control);
    padding: 0 1.1rem;
    border-radius: var(--radius-m);
    font-size: var(--text-s);
    font-weight: 600;
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .icon {
    display: grid;
    place-items: center;
    width: var(--control);
    padding: 0;
    border: 0;
    background: transparent;
  }

  .icon svg {
    width: 1rem;
    height: 1rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .primary {
    border: 0;
    background: var(--fill);
    color: var(--fill-on);
  }

  .quiet {
    border: 1px solid var(--line-strong);
    background: transparent;
  }

  .danger {
    border: 1px solid var(--critical);
    background: transparent;
    color: var(--critical);
  }

  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--soft);
    font-weight: 500;
    text-decoration: underline;
    text-decoration-color: var(--soft);
    text-underline-offset: 4px;
  }

  .confirm {
    display: flex;
    gap: 0.75rem;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.75rem;
    margin-top: 1rem;
  }

  .add-button,
  .new-plan {
    margin-top: 1rem;
  }

  .new-plan {
    margin-top: 2.5rem;
  }

  .add {
    display: grid;
    gap: 0.4rem;
    margin-top: 1rem;
    padding: 1rem;
    border-radius: var(--radius-m);
    background: var(--surface);
  }

  .add input:not([type='radio']),
  .add select {
    background: var(--bg);
  }

  .what {
    color: var(--soft);
    font-size: var(--text-s);
  }

  .inline {
    display: flex;
    gap: 0.5rem;
  }

  .inline select {
    flex: 1;
  }

  .measure {
    display: grid;
    gap: 0.25rem;
    margin: 0.5rem 0 0;
    padding: 0;
    border: 0;
  }

  .measure label {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 2.25rem;
  }
</style>
