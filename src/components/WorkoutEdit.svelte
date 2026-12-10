<script lang="ts">
  import { timeIn, zonedIso } from '../lib/dates';
  import { record } from '../lib/device.svelte';
  import { nameOf, type Model, type Workout } from '../lib/model';
  import { currentEntries, measurementOf, own } from '../lib/records';
  import { correctEntry, defaultSets, draftSetsOf, editSession, setsComplete, type DraftSet } from '../lib/training';
  import type { RawData, RawEntry } from '../lib/types';
  import SetsEditor from './SetsEditor.svelte';

  /** Corrections of a past workout: exercises, start and end, retraction. Nothing is deleted. */
  let { workout, data, model }: { workout: Workout; data: RawData; model: Model } = $props();

  const session = $derived(own(data.sessions, workout.id));
  const tz = $derived(data.timezone);
  const entries = $derived([...workout.entries, ...workout.skipped].sort((a, b) => (a.plan_position ?? 99) - (b.plan_position ?? 99)));

  let editing = $state<string | null>(null);
  let sets = $state<DraftSet[]>([]);
  let start = $state('');
  let end = $state('');
  let confirmRetract = $state(false);
  let message = $state<string | null>(null);

  $effect(() => {
    start = session?.started_at ? timeIn(session.started_at, tz) : '';
    end = session?.ended_at ? timeIn(session.ended_at, tz) : '';
  });

  function measurement(entry: RawEntry) {
    const plan = Object.values(model.plans)
      .flatMap((p) => p.exercises)
      .find((e) => e.exercise_id === entry.exercise_id);
    if (plan) return plan.measurement;
    return measurementOf(currentEntries(data).filter((e) => e.exercise_id === entry.exercise_id).flatMap((e) => e.sets));
  }

  function edit(entry: RawEntry) {
    editing = entry.entry_id;
    sets = entry.sets.length > 0 ? draftSetsOf(entry) : defaultSets(measurement(entry), 3);
  }

  async function send(task: () => Promise<void>, done: string) {
    try {
      await task();
      message = done;
    } catch {
      message = 'Nicht gespeichert: Der Gerätespeicher hat den Schritt abgelehnt.';
    }
  }

  function saveEntry(entry: RawEntry) {
    void send(() => record([correctEntry(entry, data, sets, measurement(entry))]), 'Korrektur gespeichert.').then(() => (editing = null));
  }

  function saveTimes() {
    if (!session || !workout.date) return;
    const startedAt = start ? zonedIso(workout.date, start, tz) : null;
    let endedAt = end ? zonedIso(workout.date, end, tz) : null;
    // An end before the start went past midnight.
    if (startedAt && endedAt && endedAt < startedAt) endedAt = new Date(Date.parse(endedAt) + 86_400_000).toISOString();
    void send(() => record([editSession(session, { started_at: startedAt, ended_at: endedAt }, new Date())]), 'Zeiten gespeichert.');
  }

  function retract() {
    if (!session) return;
    void send(() => record([editSession(session, { status: 'retracted' }, new Date())]), 'Training zurückgezogen.');
  }
</script>

<div class="edit">
  {#if message}<p class="message" role="status">{message}</p>{/if}

  {#if session}
    <ul class="rows">
      {#each entries as entry (entry.entry_id)}
        <li>
          <div class="line">
            <span>{nameOf(model, entry.exercise_id)}</span>
            {#if editing !== entry.entry_id}
              <button type="button" class="link" onclick={() => edit(entry)}>Ändern</button>
            {/if}
          </div>
          {#if editing === entry.entry_id}
            {@const m = measurement(entry)}
            <SetsEditor {sets} measurement={m} label={entry.exercise_id} onchange={(next) => (sets = next)} />
            <div class="actions">
              <button type="button" class="quiet" disabled={!setsComplete(sets, m)} onclick={() => saveEntry(entry)}>Korrektur speichern</button>
              <button type="button" class="link" onclick={() => (editing = null)}>Abbrechen</button>
            </div>
          {/if}
        </li>
      {/each}
    </ul>

    <div class="times" role="group" aria-label="Start und Ende">
      <label>Start <input type="time" bind:value={start} /></label>
      <label>Ende <input type="time" bind:value={end} /></label>
      <button type="button" class="quiet" onclick={saveTimes}>Zeiten speichern</button>
    </div>

    {#if confirmRetract}
      <p>Das Training zählt danach nicht mehr. Es bleibt in der Datei, wird aber nirgends mehr gezeigt.</p>
      <div class="actions">
        <button type="button" class="danger" onclick={retract}>Training zurückziehen</button>
        <button type="button" class="link" onclick={() => (confirmRetract = false)}>Abbrechen</button>
      </div>
    {:else}
      <button type="button" class="link" onclick={() => (confirmRetract = true)}>Aus Versehen erfasst? Training zurückziehen</button>
    {/if}
  {:else}
    <p class="message">Dieses Training hat keine Sitzung in der Datei und lässt sich nicht bearbeiten.</p>
  {/if}
</div>

<style>
  .edit {
    display: grid;
    gap: 0.75rem;
    margin-top: 0.75rem;
    padding: 0.75rem 1rem 1rem;
    border-radius: 12px;
    background: var(--bg);
    font-size: var(--step--1);
  }

  .rows li {
    padding: 0.35rem 0;
    border-bottom: 1px solid var(--rule);
  }

  .line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    font-size: var(--step-0);
  }

  .times {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: 0.75rem;
  }

  .times label {
    display: grid;
    gap: 0.2rem;
    color: var(--ink-2);
  }

  input {
    min-height: 2.75rem;
    padding: 0 0.5rem;
    border: 1px solid var(--rule);
    border-radius: 8px;
    background: var(--raised);
    color: var(--ink);
    font: inherit;
    font-size: var(--step-0);
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 0.75rem;
    margin-top: 0.5rem;
  }

  button {
    min-height: 2.75rem;
    padding: 0 1rem;
    border-radius: 999px;
    font-weight: 650;
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.45;
  }

  .quiet {
    border: 1px solid var(--rule);
    background: var(--raised);
  }

  .danger {
    border: 1px solid var(--warn);
    background: transparent;
    color: var(--warn);
  }

  .link {
    justify-self: start;
    padding: 0;
    border: 0;
    background: none;
    color: var(--ink-2);
    font-weight: 500;
    text-decoration: underline;
    text-decoration-color: var(--rule);
    text-underline-offset: 3px;
  }

  .message {
    color: var(--ink-2);
  }
</style>
