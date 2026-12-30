<script lang="ts">
  import { timeIn, zonedIso } from '../lib/dates';
  import { record } from '../lib/device.svelte';
  import { endWorkout, proposedEnd, type Draft } from '../lib/training';

  /** Asks whether to end a workout that has been open for hours, proposing the time of the last exercise. */
  let { draft, timeZone, ondismiss }: { draft: Draft; timeZone: string; ondismiss: () => void } = $props();

  let time = $derived(timeIn(proposedEnd(draft).toISOString(), timeZone));
  let failed = $state(false);

  async function end() {
    let at = Date.parse(zonedIso(draft.session.workout_date, time, timeZone));
    const started = Date.parse(draft.session.started_at ?? draft.session.updated_at);
    // A time before the start means the workout ran past midnight.
    if (at < started) at += 86_400_000;
    try {
      await record([endWorkout(draft, new Date(at), new Date())], null);
    } catch {
      failed = true;
    }
  }
</script>

<div class="prompt" role="alertdialog" aria-labelledby="stale-title" aria-describedby="stale-text">
  <p id="stale-title" class="title">Training {draft.session.plan} ist noch offen</p>
  <p id="stale-text">
    Es läuft seit {timeIn(draft.session.started_at ?? draft.session.updated_at, timeZone)} Uhr. Beenden mit der Zeit der letzten erfassten
    Übung?
  </p>
  <div class="row">
    <label>Ende <input type="time" bind:value={time} required /></label>
    <button type="button" class="primary" disabled={!time} onclick={end}>Training beenden</button>
    <button type="button" class="link" onclick={ondismiss}>Weitermachen</button>
  </div>
  {#if failed}<p role="alert">Nicht gespeichert: Der Gerätespeicher hat den Schritt abgelehnt.</p>{/if}
</div>

<style>
  .prompt {
    margin-top: 1.5rem;
    padding: 1rem;
    border-left: 4px solid var(--green);
    border-radius: 0 10px 10px 0;
    background: var(--raised);
  }

  .title {
    font-weight: 750;
  }

  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: 0.75rem;
    margin-top: 0.75rem;
  }

  label {
    display: grid;
    gap: 0.2rem;
    color: var(--ink-2);
    font-size: var(--step--1);
  }

  input {
    min-height: 2.75rem;
    padding: 0 0.5rem;
    border: 1px solid var(--rule);
    border-radius: 8px;
    background: var(--bg);
    color: var(--ink);
    font: inherit;
  }

  button {
    min-height: var(--control);
    padding: 0 1.1rem;
    border-radius: var(--radius-m);
    font-weight: 600;
    cursor: pointer;
  }

  .primary {
    border: 0;
    background: var(--fill);
    color: var(--fill-on);
  }

  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--ink-2);
    text-decoration: underline;
    text-decoration-color: var(--rule);
    text-underline-offset: 3px;
  }
</style>
