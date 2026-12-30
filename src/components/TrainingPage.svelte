<script lang="ts">
  import { ArrowLeft, Check, Minus } from '@lucide/svelte';
  import { auth, openPrompt } from '../lib/auth.svelte';
  import { timeIn } from '../lib/dates';
  import { device, record, saveDraft, sync } from '../lib/device.svelte';
  import { localizeSets } from '../lib/format';
  import { i18n } from '../lib/i18n';
  import { nameOf, type Model } from '../lib/model';
  import { own } from '../lib/records';
  import {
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

  const MEASUREMENTS: Measurement[] = ['reps_weight', 'reps', 'duration'];

  /** Index of the exercise whose values are open for editing. */
  let editing = $state<number | null>(null);
  let failed = $state<string | null>(null);
  let confirmEnd = $state(false);
  let confirmDiscard = $state(false);
  let busy = $state(false);
  let adding = $state(false);
  let pick = $state('');
  let newName = $state('');
  let newMeasurement = $state<Measurement>('reps_weight');
  let noteFor = $state<string | null>(null);
  let noteText = $state('');

  const t = $derived(i18n.t);
  const tz = $derived(data.timezone);
  const doneCount = $derived(draft.exercises.filter((e) => e.status !== 'open').length);
  const totalCount = $derived(draft.exercises.length);
  const progressPct = $derived(totalCount > 0 ? Math.round((doneCount / totalCount) * 1000) / 10 : 0);
  const open = $derived(draft.exercises.filter((e) => e.status === 'open').length);
  const startedTime = $derived(timeIn(draft.session.started_at ?? draft.session.updated_at, tz));
  const known = $derived(
    knownExercises(data, model.names).filter((k) => !draft.exercises.some((e) => e.exercise_id === k.exercise_id)),
  );

  async function run(task: () => Promise<void>) {
    try {
      await task();
      failed = null;
    } catch {
      failed = t.training.saveFailed;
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
    if (busy) return;
    busy = true;
    const now = new Date();
    void run(() => record([endWorkout(draft, now, now)], null))
      .then(() => !failed && onclose())
      .finally(() => (busy = false));
  }

  function discard() {
    if (busy) return;
    busy = true;
    void run(() => record([discardWorkout(draft, new Date())], null))
      .then(() => !failed && onclose())
      .finally(() => (busy = false));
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
    const taken = new Set([
      ...knownExercises(data, model.names).map((k) => k.exercise_id),
      ...draft.exercises.map((e) => e.exercise_id),
    ]);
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

  function commentFor(id: string): string | null {
    return own(data.exercise_comments, id)?.text ?? null;
  }
</script>

<section class="training" aria-labelledby="training-title">
  <header class="focus-head">
    <button type="button" class="back-btn" onclick={onclose} aria-label={t.common.back}>
      <ArrowLeft size={20} strokeWidth={1.75} aria-hidden="true" />
    </button>
    <h1 id="training-title" class="focus-title" tabindex="-1">{t.common.workout(draft.session.plan)}</h1>
    <span class="meta" aria-label={t.training.progressAria(doneCount, totalCount)}>
      {startedTime} · {doneCount}/{totalCount}
    </span>
  </header>

  <div
    class="progress"
    role="progressbar"
    aria-valuenow={doneCount}
    aria-valuemin={0}
    aria-valuemax={totalCount}
    aria-label={t.training.progressAria(doneCount, totalCount)}
  >
    <i style:width="{progressPct}%"></i>
  </div>

  {#if auth.expired}
    <div class="expired-bar" role="status">
      <span class="expired-text">{t.auth.gymExpiredBar(device.outbox.length)}</span>
      <button type="button" class="expired-btn" onclick={() => openPrompt()}>{t.auth.loginBtn}</button>
    </div>
  {:else if device.outbox.length > 0}
    <div class="sync-row">
      <button type="button" class="unsent" onclick={() => sync()} title={device.sendError ?? t.common.sendNow}>
        {device.syncing ? t.common.sending : t.common.unsent(device.outbox.length)}
      </button>
    </div>
  {/if}

  {#if failed}
    <p class="error" role="alert">{failed}</p>
  {/if}

  <ol class="list">
    {#each draft.exercises as ex, i (ex.exercise_id)}
      <li class={['exercise', ex.status === 'done' && 'done', ex.status === 'skipped' && 'skipped']}>
        <div class="head">
          <span class="mark" aria-hidden="true">
            {#if ex.status === 'done'}
              <Check size={15} strokeWidth={2.25} />
            {:else if ex.status === 'skipped'}
              <Minus size={15} strokeWidth={2.25} />
            {:else}
              <span class="figure">{i + 1}</span>
            {/if}
          </span>
          <div class="title">
            <h2 class="name">
              {ex.name}
              {#if ex.extra}<span class="tag">{t.training.extraTag}</span>{/if}
            </h2>
            <p class="values figure">
              {ex.status === 'skipped' ? t.training.skipped : localizeSets(summary(ex.sets, ex.measurement))}
            </p>
            {#if ex.status === 'done'}<span class="visually-hidden">{t.training.doneSr}</span>{/if}
          </div>
        </div>

        {#if commentFor(ex.exercise_id) && ex.status === 'open'}
          <p class="note">{commentFor(ex.exercise_id)}</p>
        {/if}

        {#if editing === i}
          <SetsEditor sets={ex.sets} measurement={ex.measurement} label={ex.name} onchange={(sets) => change(i, sets)} />
        {/if}

        {#if noteFor === ex.exercise_id}
          <div class="note-edit">
            <label for="note-{i}" class="what">{t.training.noteLabel}</label>
            <textarea id="note-{i}" rows="2" maxlength="1000" bind:value={noteText}></textarea>
            <div class="actions">
              <button type="button" class="quiet" onclick={saveNote}>{t.training.saveNoteBtn}</button>
              <button type="button" class="link" onclick={() => (noteFor = null)}>{t.common.cancel}</button>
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
              {ex.status === 'open' ? t.training.doneBtn : t.training.saveChangeBtn}
            </button>
          {/if}
          {#if ex.status === 'open'}
            <button type="button" class="quiet" onclick={() => finish(i, 'skipped')}>{t.training.skipBtn}</button>
            {#if editing !== i}
              <button type="button" class="link" onclick={() => (editing = i)}>{t.training.adjustBtn}</button>
            {/if}
          {:else if editing !== i}
            <button type="button" class="link" onclick={() => (editing = i)}>
              {ex.status === 'skipped' ? t.training.doAnywayBtn : t.common.change}
            </button>
          {/if}
          {#if noteFor !== ex.exercise_id && (ex.status !== 'open' || editing === i)}
            <button type="button" class="link" onclick={() => openNote(ex.exercise_id)}>{t.training.noteBtn}</button>
          {/if}
        </div>
        {#if !setsComplete(ex.sets, ex.measurement) && (ex.status === 'open' || editing === i)}
          <p class="hint">{t.training.incompleteHint(ex.measurement)}</p>
        {/if}
      </li>
    {/each}
  </ol>

  {#if adding}
    <div class="add" role="group" aria-label={t.training.addGroupLabel}>
      {#if known.length > 0}
        <label class="what" for="pick">{t.training.knownExercise}</label>
        <div class="inline">
          <select id="pick" bind:value={pick}>
            <option value="">{t.training.choosePlaceholder}</option>
            {#each known as k (k.exercise_id)}
              <option value={k.exercise_id}>{nameOf(model, k.exercise_id)}</option>
            {/each}
          </select>
          <button type="button" class="quiet" disabled={!pick} onclick={addPicked}>{t.common.add}</button>
        </div>
      {/if}
      <label class="what" for="new-name">{t.training.orNewExercise}</label>
      <input id="new-name" maxlength="80" placeholder={t.training.namePlaceholder} bind:value={newName} />
      <fieldset class="measure">
        <legend class="what">{t.training.measuredIn}</legend>
        {#each MEASUREMENTS as value (value)}
          <label><input type="radio" name="measurement" {value} bind:group={newMeasurement} /> {t.measurements[value]}</label>
        {/each}
      </fieldset>
      <div class="actions">
        <button type="button" class="quiet" disabled={!newName.trim()} onclick={addNew}>{t.training.addNewBtn}</button>
        <button type="button" class="link" onclick={() => (adding = false)}>{t.common.cancel}</button>
      </div>
      <p class="hint">{t.training.addTodayHint}</p>
    </div>
  {:else}
    <button type="button" class="quiet add-button" onclick={() => (adding = true)}>{t.training.addTodayBtn}</button>
  {/if}

  <div class="finish">
    {#if confirmEnd}
      <p role="alert">{t.training.openRemaining(open)}</p>
      <div class="actions">
        <button type="button" class="primary" onclick={end} disabled={busy}>{t.training.endBtn}</button>
        <button type="button" class="link" onclick={() => (confirmEnd = false)} disabled={busy}>{t.training.continueBtn}</button>
      </div>
    {:else}
      <button type="button" class="primary wide" onclick={() => (open > 0 ? (confirmEnd = true) : end())} disabled={busy}>{t.training.endBtn}</button>
    {/if}

    {#if confirmDiscard}
      <p role="alert">{t.training.discardConfirm}</p>
      <div class="actions">
        <button type="button" class="danger" onclick={discard} disabled={busy}>{t.training.discardBtn}</button>
        <button type="button" class="link" onclick={() => (confirmDiscard = false)} disabled={busy}>{t.common.cancel}</button>
      </div>
    {:else}
      <button type="button" class="link" onclick={() => (confirmDiscard = true)} disabled={busy}>{t.training.discardPrompt}</button>
    {/if}
  </div>
</section>

<style>
  .focus-head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: var(--control);
  }

  .back-btn {
    display: grid;
    place-items: center;
    width: var(--control);
    height: var(--control);
    margin-left: -0.65rem;
    padding: 0;
    border: 0;
    border-radius: var(--radius-s);
    background: transparent;
    color: var(--soft);
    cursor: pointer;
  }

  .back-btn:hover {
    color: var(--ink);
  }

  .focus-title {
    flex: 1;
    min-width: 0;
    font-size: 1.5rem;
    font-weight: 600;
    letter-spacing: var(--tracking-heading);
    line-height: 1.2;
  }

  .focus-title:focus {
    outline: none;
  }

  .meta {
    color: var(--soft);
    font-size: var(--text-s);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .progress {
    height: 3px;
    margin-top: 0.5rem;
    background: var(--surface-2);
  }

  .progress i {
    display: block;
    height: 100%;
    background: var(--accent);
    transition: width 0.2s;
  }

  .sync-row {
    display: flex;
    justify-content: flex-end;
    margin-top: 0.75rem;
  }

  .expired-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 0.75rem;
    margin-top: 0.75rem;
    padding: 0.65rem 0.85rem;
    border-left: 3px solid var(--warn);
    border-radius: 0 var(--radius-s) var(--radius-s) 0;
    background: var(--surface);
    font-size: var(--text-s);
  }

  .expired-text {
    color: var(--ink);
    flex: 1 1 12rem;
  }

  .expired-btn {
    min-height: var(--control);
    padding: 0 0.85rem;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-m);
    background: transparent;
    color: var(--ink);
    font-size: var(--text-s);
    font-weight: 600;
    cursor: pointer;
  }

  .expired-btn:hover {
    border-color: var(--ink);
  }

  .unsent {
    min-height: var(--control);
    padding: 0 0.85rem;
    border: 1px dashed var(--line-strong);
    border-radius: var(--radius-m);
    background: transparent;
    color: var(--soft);
    font-size: var(--text-s);
    font-weight: 600;
    cursor: pointer;
  }

  .list {
    margin-top: 1rem;
  }

  .exercise {
    padding: 1rem 0;
    border-top: 1px solid var(--line);
  }

  .exercise:first-child {
    border-top: 0;
  }

  .exercise:last-child {
    border-bottom: 1px solid var(--line);
  }

  .head {
    display: grid;
    grid-template-columns: 1.75rem 1fr;
    gap: 0.65rem;
    align-items: start;
  }

  .mark {
    display: grid;
    place-items: center;
    width: 1.5rem;
    height: 1.5rem;
    margin-top: 0.1rem;
    border-radius: 50%;
    color: var(--soft);
    font-size: var(--text-s);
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
    font-size: var(--text-m);
    font-weight: 500;
    line-height: 1.3;
  }

  .tag {
    margin-left: 0.35rem;
    padding: 0.05rem 0.45rem;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-s);
    color: var(--soft);
    font-size: var(--text-xs);
    font-weight: 500;
  }

  /* The values from last time, stamped large: the one thing to read between sets. */
  .values {
    margin-top: 0.2rem;
    font-size: 1.5rem;
    line-height: 1.15;
  }

  .done .values,
  .skipped .values {
    color: var(--soft);
    font-size: var(--text-s);
    font-weight: 400;
    letter-spacing: 0;
  }

  .note {
    margin: 0.45rem 0 0 2.4rem;
    padding: 0.35rem 0.65rem;
    border-left: 2px solid var(--accent);
    background: var(--surface);
    color: var(--soft);
    font-size: var(--text-s);
  }

  .exercise > :global(.editor),
  .exercise > .actions,
  .exercise > .hint,
  .note-edit {
    margin-left: 2.4rem;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.85rem;
    margin-top: 0.75rem;
  }

  .done .actions,
  .skipped .actions {
    margin-top: 0.25rem;
  }

  button:not(.back-btn) {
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
    min-height: var(--control);
    padding: 0;
    border: 0;
    background: none;
    color: var(--soft);
    font-weight: 500;
    text-decoration: underline;
    text-decoration-color: var(--soft);
    text-underline-offset: 4px;
  }

  .hint,
  .what {
    color: var(--soft);
    font-size: var(--text-s);
  }

  .hint {
    margin-top: 0.4rem;
  }

  .error {
    margin-top: 1.25rem;
    padding: 0.75rem 1rem;
    border-left: 3px solid var(--warn);
    background: var(--surface);
  }

  .add-button {
    margin-top: 1.5rem;
  }

  .add,
  .note-edit {
    display: grid;
    gap: 0.4rem;
    margin-top: 1.25rem;
    padding: 1rem;
    border-radius: var(--radius-m);
    background: var(--surface);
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
    min-height: var(--control);
    padding: 0 0.75rem;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-s);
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
    margin-top: 2rem;
  }
</style>
