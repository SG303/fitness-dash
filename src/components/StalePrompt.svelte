<script lang="ts">
  import { timeIn, zonedIso } from '../lib/dates';
  import { record } from '../lib/device.svelte';
  import { i18n } from '../lib/i18n';
  import { endWorkout, proposedEnd, type Draft } from '../lib/training';

  /** Asks whether to end a workout that has been open for hours, proposing the time of the last exercise. */
  let { draft, timeZone, ondismiss }: { draft: Draft; timeZone: string; ondismiss: () => void } = $props();

  const t = $derived(i18n.t);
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
  <p id="stale-title" class="title">{t.stale.title(draft.session.plan)}</p>
  <p id="stale-text">{t.stale.body(timeIn(draft.session.started_at ?? draft.session.updated_at, timeZone))}</p>
  <div class="row">
    <label>{t.stale.endLabel} <input type="time" bind:value={time} required /></label>
    <button type="button" class="primary" disabled={!time} onclick={end}>{t.stale.endBtn}</button>
    <button type="button" class="link" onclick={ondismiss}>{t.stale.continueBtn}</button>
  </div>
  {#if failed}<p role="alert">{t.stale.saveFailed}</p>{/if}
</div>

<style>
  .prompt {
    margin-top: 1.25rem;
    padding: 1rem;
    border-left: 4px solid var(--accent);
    border-radius: 0 var(--radius-m) var(--radius-m) 0;
    background: var(--surface);
  }

  .title {
    font-weight: 600;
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
    color: var(--soft);
    font-size: var(--text-s);
  }

  input {
    min-height: var(--control);
    padding: 0 0.5rem;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-s);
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
    color: var(--soft);
    text-decoration: underline;
    text-decoration-color: var(--soft);
    text-underline-offset: 4px;
  }
</style>
