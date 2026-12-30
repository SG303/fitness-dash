<script lang="ts">
  import { record } from '../lib/device.svelte';
  import { nameOf as displayName, type Model } from '../lib/model';
  import { MAX_PLAN_EXERCISES, MAX_PLAN_SETS } from '../lib/records';
  import { MEASUREMENT_NAMES, knownExercises, nextPlanKey, planRecord, slugFor, storeDerivedPlans } from '../lib/training';
  import type { Measurement, RawData, RawPlanExercise } from '../lib/types';

  let { data, model }: { data: RawData; model: Model } = $props();

  /** Unsaved edits per plan key; a plan without edits shows the stored one. */
  let edits = $state<Record<string, RawPlanExercise[]>>({});
  let message = $state<string | null>(null);
  let adding = $state<string | null>(null);
  let pick = $state('');
  let newName = $state('');
  let newMeasurement = $state<Measurement>('reps_weight');
  let confirmRemove = $state<string | null>(null);

  const keys = $derived(model.rotation);
  const known = $derived(knownExercises(data, model.names));
  const exercisesOf = (key: string) => edits[key] ?? model.plans[key]?.exercises ?? [];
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
    try {
      const now = new Date();
      await record([...storeDerivedPlans(data, model.plans, now).filter((r) => r.plan !== key), planRecord(key, exercises, removed, model.plans[key]?.updated_at, now)]);
      const { [key]: _dropped, ...rest } = edits;
      void _dropped;
      edits = rest;
      message = done;
    } catch {
      message = 'Nicht gespeichert: Der Gerätespeicher hat den Schritt abgelehnt.';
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
    if (key) void send(key, [], false, `Training ${key} hinzugefügt. Füge jetzt Übungen hinzu.`);
  }
</script>

<section class="plans" aria-labelledby="plans-title">
  <h1 id="plans-title" class="headline" tabindex="-1">Pläne</h1>
  <p class="subline">
    Die Pläne wechseln sich in alphabetischer Reihenfolge ab: {keys.length > 1 ? `${keys.join(', ')}, dann wieder ${keys[0]}` : keys.join('')}.
    Änderungen gelten ab dem nächsten Training; vergangene Trainings bleiben, wie sie sind.
  </p>
  {#if message}<p class="message" role="status">{message}</p>{/if}

  {#each keys as key (key)}
    {@const list = exercisesOf(key)}
    <section class="plan" aria-labelledby="plan-{key}">
      <div class="plan-head">
        <h2 id="plan-{key}" class="section-title">Training {key}</h2>
        {#if confirmRemove === key}
          <span class="confirm">
            <button type="button" class="danger" onclick={() => void send(key, model.plans[key].exercises, true, `Training ${key} entfernt.`).then(() => (confirmRemove = null))}>
              Entfernen
            </button>
            <button type="button" class="link" onclick={() => (confirmRemove = null)}>Abbrechen</button>
          </span>
        {:else}
          <button type="button" class="link" onclick={() => (confirmRemove = key)}>Plan entfernen</button>
        {/if}
      </div>

      <ol class="list">
        {#each list as e, i (e.exercise_id)}
          <li>
            <span class="index figure" aria-hidden="true">{i + 1}</span>
            <div class="fields">
              <label class="visually-hidden" for="name-{key}-{i}">Name</label>
              <input
                id="name-{key}-{i}"
                maxlength="80"
                value={nameOf(e)}
                onchange={(ev) => update(key, i, { name: ev.currentTarget.value.trim() || null })}
              />
              <p class="meta">
                {MEASUREMENT_NAMES[e.measurement]},
                <label>
                  Sätze
                  <select value={e.sets} onchange={(ev) => update(key, i, { sets: Number(ev.currentTarget.value) })}>
                    {#each Array.from({ length: MAX_PLAN_SETS }, (_, n) => n + 1) as n (n)}
                      <option value={n}>{n}</option>
                    {/each}
                  </select>
                </label>
              </p>
            </div>
            <div class="tools">
              <button type="button" class="icon" disabled={i === 0} onclick={() => move(key, i, -1)} aria-label="{nameOf(e)} nach oben">
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4" /></svg>
              </button>
              <button type="button" class="icon" disabled={i === list.length - 1} onclick={() => move(key, i, 1)} aria-label="{nameOf(e)} nach unten">
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
              </button>
              <button type="button" class="icon" onclick={() => change(key, list.filter((_, j) => j !== i))} aria-label="{nameOf(e)} aus dem Plan entfernen">
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg>
              </button>
            </div>
          </li>
        {/each}
      </ol>
      {#if list.length === 0}<p class="message">Noch keine Übungen.</p>{/if}

      {#if adding === key}
        {@const available = known.filter((k) => !list.some((e) => e.exercise_id === k.exercise_id))}
        <div class="add" role="group" aria-label="Übung zu Training {key} hinzufügen">
          {#if available.length > 0}
            <label class="what" for="pick-{key}">Bekannte Übung</label>
            <div class="inline">
              <select id="pick-{key}" bind:value={pick}>
                <option value="">Auswählen …</option>
                {#each available as k (k.exercise_id)}
                  <option value={k.exercise_id}>{displayName(model, k.exercise_id)}</option>
                {/each}
              </select>
              <button type="button" class="quiet" disabled={!pick} onclick={() => addPicked(key)}>Hinzufügen</button>
            </div>
          {/if}
          <label class="what" for="new-{key}">Oder neue Übung</label>
          <input id="new-{key}" maxlength="80" placeholder="Name" bind:value={newName} />
          <fieldset class="measure">
            <legend class="what">Gemessen in (lässt sich später nicht ändern)</legend>
            {#each Object.entries(MEASUREMENT_NAMES) as [value, name] (value)}
              <label><input type="radio" name="measurement-{key}" {value} bind:group={newMeasurement} /> {name}</label>
            {/each}
          </fieldset>
          <div class="actions">
            <button type="button" class="quiet" disabled={!newName.trim()} onclick={() => addNew(key)}>Neue Übung hinzufügen</button>
            <button type="button" class="link" onclick={() => (adding = null)}>Abbrechen</button>
          </div>
        </div>
      {:else if list.length < MAX_PLAN_EXERCISES}
        <button type="button" class="quiet add-button" onclick={() => (adding = key)}>Übung hinzufügen</button>
      {/if}

      {#if edits[key]}
        <div class="actions">
          <button type="button" class="primary" onclick={() => send(key, list, false, `Training ${key} gespeichert.`)}>Training {key} speichern</button>
          <button type="button" class="link" onclick={() => change(key, model.plans[key]?.exercises ?? [])}>Änderungen verwerfen</button>
        </div>
      {/if}
    </section>
  {/each}

  {#if nextPlanKey(Object.keys(model.plans))}
    <button type="button" class="quiet new-plan" onclick={addPlan}>Plan {nextPlanKey(Object.keys(model.plans))} hinzufügen</button>
  {/if}
</section>

<style>
  .plans {
    margin-top: 2rem;
  }

  .message {
    margin-top: 1rem;
    color: var(--ink-2);
    font-size: var(--step--1);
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
    border-top: 1px solid var(--rule);
  }

  .list li:last-child {
    border-bottom: 1px solid var(--rule);
  }

  .index {
    padding-top: 0.5rem;
    color: var(--ink-3);
    font-size: var(--step-1);
  }

  .fields {
    display: grid;
    gap: 0.25rem;
    min-width: 0;
  }

  .meta {
    color: var(--ink-2);
    font-size: var(--step--1);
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
    font-weight: 600;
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
    color: var(--ink-2);
    font-weight: 500;
    text-decoration: underline;
    text-decoration-color: var(--rule);
    text-underline-offset: 3px;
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
    border-radius: 12px;
    background: var(--raised);
  }

  .add input:not([type='radio']),
  .add select {
    background: var(--bg);
  }

  .what {
    color: var(--ink-2);
    font-size: var(--step--1);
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
