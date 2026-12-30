<script lang="ts">
  import { timeIn } from '../lib/dates';
  import { record, saveDraft } from '../lib/device.svelte';
  import { nameOf, type Model } from '../lib/model';
  import { own } from '../lib/records';
  import {
    MEASUREMENT_NAMES,
    addExtra,
    commentRecord,
    discardWorkout,
    endWorkout,
    finishExercise,
    knownExercises,
    setsComplete,
    slugFor,
    summary,
    type Draft,
    type DraftSet,
  } from '../lib/training';
  import type { Measurement, RawData } from '../lib/types';
  import SetsEditor from './SetsEditor.svelte';

  let { draft, data, model, onclose }: { draft: Draft; data: RawData; model: Model; onclose: () => void } = $props();

  /** Index of the exercise whose values are open for editing. */
  let editing = $state<number | null>(null);
  let failed = $state<string | null>(null);
  let confirmEnd = $state(false);
  let confirmDiscard = $state(false);
  let adding = $state(false);
  let pick = $state('');
  let newName = $state('');
  let newMeasurement = $state<Measurement>('reps_weight');
  let noteFor = $state<string | null>(null);
  let noteText = $state('');

  const tz = $derived(data.timezone);
  const doneCount = $derived(draft.exercises.filter((e) => e.status !== 'open').length);
  const open = $derived(draft.exercises.filter((e) => e.status === 'open').length);
  const known = $derived(knownExercises(data, model.names).filter((k) => !draft.exercises.some((e) => e.exercise_id === k.exercise_id)));

  async function run(task: () => Promise<void>) {
    try {
      await task();
      failed = null;
    } catch {
      failed = 'Nicht gespeichert: Der Gerätespeicher hat den Schritt abgelehnt. Versuche es nochmals.';
    }
  }

  function change(index: number, sets: DraftSet[]) {
    const next = { ...draft, exercises: draft.exercises.map((e, i) => (i === index ? { ...e, sets } : e)) };
    void run(() => saveDraft(next));
  }

  function finish(index: number, outcome: 'done' | 'skipped') {
    const { draft: next, record: entry } = finishExercise(draft, index, outcome, new Date());
    editing = null;
    void run(() => record([entry], next));
  }

  function end() {
    const now = new Date();
    void run(() => record([endWorkout(draft, now, now)], null)).then(() => !failed && onclose());
  }

  function discard() {
    void run(() => record([discardWorkout(draft, new Date())], null)).then(() => !failed && onclose());
  }

  function addPicked() {
    const exercise = known.find((k) => k.exercise_id === pick);
    if (!exercise) return;
    const next = addExtra(draft, data, exercise, nameOf(model, exercise.exercise_id));
    void run(() => saveDraft(next)).then(() => {
      adding = false;
      pick = '';
      editing = next.exercises.length - 1;
    });
  }

  function addNew() {
    const name = newName.trim();
    if (!name) return;
    const taken = new Set([...knownExercises(data, model.names).map((k) => k.exercise_id), ...draft.exercises.map((e) => e.exercise_id)]);
    const exercise = { exercise_id: slugFor(name, taken), name, measurement: newMeasurement, sets: 3 };
    const next = addExtra(draft, data, exercise, name);
    void run(() => saveDraft(next)).then(() => {
      adding = false;
      newName = '';
      editing = next.exercises.length - 1;
    });
  }

  function openNote(id: string) {
    noteFor = id;
    noteText = own(data.exercise_comments, id)?.text ?? '';
  }

  function saveNote() {
    if (!noteFor) return;
    const previous = own(data.exercise_comments, noteFor)?.updated_at;
    const id = noteFor;
    void run(() => record([commentRecord(id, noteText, previous, new Date())])).then(() => (noteFor = null));
  }
</script>

<section class="training" aria-labelledby="training-title">
  <h1 id="training-title" class="headline" tabindex="-1">Training {draft.session.plan}</h1>
  <p class="subline">
    Gestartet um {timeIn(draft.session.started_at ?? draft.session.updated_at, tz)}. {doneCount} von {draft.exercises.length} Übungen
    erfasst.
  </p>

  {#if failed}
    <p class="error" role="alert">{failed}</p>
  {/if}

  <ol class="list">
    {#each draft.exercises as ex, i (ex.exercise_id)}
      {@const comment = own(data.exercise_comments, ex.exercise_id)?.text}
      <li class="exercise" class:done={ex.status === 'done'} class:skipped={ex.status === 'skipped'}>
        <div class="head">
          <span class="mark" aria-hidden="true">
            {#if ex.status === 'done'}
              <svg viewBox="0 0 16 16"><path d="m3 8.5 3.2 3L13 4.5" /></svg>
            {:else if ex.status === 'skipped'}
              <svg viewBox="0 0 16 16"><path d="M4 8h8" /></svg>
            {:else}
              <span class="figure">{i + 1}</span>
            {/if}
          </span>
          <div class="title">
            <h2 class="name">
              {ex.name}
              {#if ex.extra}<span class="tag">nur heute</span>{/if}
            </h2>
            <p class="values figure">
              {ex.status === 'skipped' ? 'Ausgelassen' : summary(ex.sets, ex.measurement)}
            </p>
            {#if ex.status === 'done'}<span class="visually-hidden">Erledigt</span>{/if}
          </div>
        </div>

        {#if comment && ex.status === 'open'}
          <p class="note">{comment}</p>
        {/if}

        {#if editing === i}
          <SetsEditor sets={ex.sets} measurement={ex.measurement} label={ex.name} onchange={(sets) => change(i, sets)} />
        {/if}

        {#if noteFor === ex.exercise_id}
          <div class="note-edit">
            <label for="note-{i}" class="what">Notiz für nächstes Mal</label>
            <textarea id="note-{i}" rows="2" maxlength="1000" bind:value={noteText}></textarea>
            <div class="actions">
              <button type="button" class="quiet" onclick={saveNote}>Notiz speichern</button>
              <button type="button" class="link" onclick={() => (noteFor = null)}>Abbrechen</button>
            </div>
          </div>
        {/if}

        <div class="actions">
          {#if ex.status === 'open' || editing === i}
            <button
              type="button"
              class="primary"
              disabled={!setsComplete(ex.sets, ex.measurement)}
              onclick={() => finish(i, 'done')}
            >
              {ex.status === 'open' ? 'Erledigt' : 'Änderung speichern'}
            </button>
          {/if}
          {#if ex.status === 'open'}
            <button type="button" class="quiet" onclick={() => finish(i, 'skipped')}>Auslassen</button>
            {#if editing !== i}
              <button type="button" class="link" onclick={() => (editing = i)}>Anpassen</button>
            {/if}
          {:else if editing !== i}
            <button type="button" class="quiet" onclick={() => (editing = i)}>
              {ex.status === 'skipped' ? 'Doch machen' : 'Ändern'}
            </button>
          {/if}
          {#if noteFor !== ex.exercise_id && (ex.status !== 'open' || editing === i)}
            <button type="button" class="link" onclick={() => openNote(ex.exercise_id)}>Notiz</button>
          {/if}
        </div>
        {#if !setsComplete(ex.sets, ex.measurement) && (ex.status === 'open' || editing === i)}
          <p class="hint">Trag zuerst {ex.measurement === 'duration' ? 'die Dauer' : ex.measurement === 'reps' ? 'die Wiederholungen' : 'Wiederholungen und Gewicht'} für jeden Satz ein.</p>
        {/if}
      </li>
    {/each}
  </ol>

  {#if adding}
    <div class="add" role="group" aria-label="Übung für heute hinzufügen">
      {#if known.length > 0}
        <label class="what" for="pick">Bekannte Übung</label>
        <div class="inline">
          <select id="pick" bind:value={pick}>
            <option value="">Auswählen …</option>
            {#each known as k (k.exercise_id)}
              <option value={k.exercise_id}>{nameOf(model, k.exercise_id)}</option>
            {/each}
          </select>
          <button type="button" class="quiet" disabled={!pick} onclick={addPicked}>Hinzufügen</button>
        </div>
      {/if}
      <label class="what" for="new-name">Oder neue Übung</label>
      <input id="new-name" maxlength="80" placeholder="Name" bind:value={newName} />
      <fieldset class="measure">
        <legend class="what">Gemessen in (lässt sich später nicht ändern)</legend>
        {#each Object.entries(MEASUREMENT_NAMES) as [value, name] (value)}
          <label><input type="radio" name="measurement" {value} bind:group={newMeasurement} /> {name}</label>
        {/each}
      </fieldset>
      <div class="actions">
        <button type="button" class="quiet" disabled={!newName.trim()} onclick={addNew}>Neue Übung hinzufügen</button>
        <button type="button" class="link" onclick={() => (adding = false)}>Abbrechen</button>
      </div>
      <p class="hint">Die Übung gilt nur für dieses Training. Den Plan änderst du unter Pläne.</p>
    </div>
  {:else}
    <button type="button" class="quiet add-button" onclick={() => (adding = true)}>Übung für heute hinzufügen</button>
  {/if}

  <div class="finish">
    {#if confirmEnd}
      <p role="alert">{open === 1 ? 'Eine Übung ist' : `${open} Übungen sind`} noch offen und werden nicht erfasst. Trotzdem beenden?</p>
      <div class="actions">
        <button type="button" class="primary" onclick={end}>Training beenden</button>
        <button type="button" class="link" onclick={() => (confirmEnd = false)}>Weitermachen</button>
      </div>
    {:else}
      <button type="button" class="primary wide" onclick={() => (open > 0 ? (confirmEnd = true) : end())}>Training beenden</button>
    {/if}

    {#if confirmDiscard}
      <p role="alert">Das Training wird zurückgezogen und zählt nicht. Die erfassten Übungen bleiben in der Datei, aber unsichtbar.</p>
      <div class="actions">
        <button type="button" class="danger" onclick={discard}>Training verwerfen</button>
        <button type="button" class="link" onclick={() => (confirmDiscard = false)}>Abbrechen</button>
      </div>
    {:else}
      <button type="button" class="link" onclick={() => (confirmDiscard = true)}>Aus Versehen gestartet? Training verwerfen</button>
    {/if}
  </div>
</section>

<style>
  .training {
    margin-top: 2rem;
  }

  .list {
    margin-top: 2rem;
  }

  .exercise {
    padding: 1rem 0;
    border-top: 1px solid var(--rule);
  }

  .exercise:last-child {
    border-bottom: 1px solid var(--rule);
  }

  .head {
    display: grid;
    grid-template-columns: 2rem 1fr;
    gap: 0.5rem;
    align-items: start;
  }

  .mark {
    display: grid;
    place-items: center;
    width: 1.75rem;
    height: 1.75rem;
    margin-top: 0.1rem;
    border-radius: 999px;
    color: var(--ink-3);
    font-size: var(--step-1);
  }

  .mark svg {
    width: 1rem;
    height: 1rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .done .mark {
    background: var(--accent);
    color: var(--accent-on);
  }

  .skipped .mark {
    border: 1.5px solid var(--warn);
    color: var(--warn);
  }

  .name {
    font-size: var(--step-0);
    font-weight: 650;
    line-height: 1.3;
  }

  .tag {
    margin-left: 0.35rem;
    padding: 0.05rem 0.45rem;
    border: 1px solid var(--rule);
    border-radius: 999px;
    color: var(--ink-2);
    font-size: var(--step--1);
    font-weight: 500;
  }

  /* The values from last time, stamped large: the one thing to read between sets. */
  .values {
    margin-top: 0.1rem;
    font-size: var(--step-3);
    line-height: 1.05;
  }

  .done .values,
  .skipped .values {
    color: var(--ink-2);
    font-size: var(--step-1);
  }

  .note {
    margin: 0.5rem 0 0 2.5rem;
    padding: 0.35rem 0.6rem;
    border-left: 2px solid var(--green);
    background: var(--raised);
    font-size: var(--step--1);
  }

  .exercise > :global(.editor),
  .exercise > .actions,
  .exercise > .hint,
  .note-edit {
    margin-left: 2.5rem;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.75rem;
    margin-top: 0.75rem;
  }

  button {
    min-height: var(--control);
    padding: 0 1rem;
    border-radius: var(--radius-m);
    font-size: var(--text-s);
    font-weight: 600;
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .primary {
    border: 0;
    background: var(--fill);
    color: var(--fill-on);
    font-size: var(--text-m);
    padding: 0 1.25rem;
  }

  .wide {
    width: 100%;
    min-height: 3.25rem;
  }

  .quiet {
    border: 1px solid var(--line-strong);
    background: transparent;
  }

  .quiet:hover:not(:disabled) {
    border-color: var(--ink);
  }

  .danger {
    border: 1px solid var(--critical);
    background: transparent;
    color: var(--critical);
  }

  .link {
    min-height: 2.75rem;
    padding: 0;
    border: 0;
    background: none;
    color: var(--ink-2);
    font-weight: 500;
    text-decoration: underline;
    text-decoration-color: var(--rule);
    text-underline-offset: 3px;
  }

  .hint,
  .what {
    color: var(--ink-2);
    font-size: var(--step--1);
  }

  .hint {
    margin-top: 0.4rem;
  }

  .error {
    margin-top: 1.5rem;
    padding: 0.75rem 1rem;
    border-left: 3px solid var(--warn);
    background: var(--raised);
  }

  .add-button {
    margin-top: 1.5rem;
  }

  .add,
  .note-edit {
    display: grid;
    gap: 0.4rem;
    margin-top: 1.5rem;
    padding: 1rem;
    border-radius: 12px;
    background: var(--raised);
  }

  .note-edit {
    margin-top: 0.75rem;
  }

  .inline {
    display: flex;
    gap: 0.5rem;
  }

  select,
  input:not([type='radio']),
  textarea {
    flex: 1;
    min-width: 0;
    min-height: 2.75rem;
    padding: 0 0.75rem;
    border: 1px solid var(--rule);
    border-radius: 8px;
    background: var(--bg);
    color: var(--ink);
    font: inherit;
  }

  textarea {
    padding: 0.5rem 0.75rem;
    resize: vertical;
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

  .finish {
    display: grid;
    gap: 1rem;
    justify-items: start;
    margin-top: 2.5rem;
  }
</style>
