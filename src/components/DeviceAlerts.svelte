<script lang="ts">
  import { device, recover } from '../lib/device.svelte';
  import { describeSets } from '../lib/model';
  import type { LogRecord } from '../lib/records';

  /** Problems with the device store or the server that need attention. Shown prominently, never hidden. */
  let { onexport }: { onexport: () => void } = $props();

  const TYPES: Record<LogRecord['type'], string> = { entry: 'Übung', session: 'Training', comment: 'Notiz', plan: 'Plan' };

  function describe(r: LogRecord): string {
    switch (r.type) {
      case 'entry':
        return `${r.exercise_name ?? r.exercise_id}, ${r.workout_date}: ${r.entry_type === 'reported_skip' ? 'ausgelassen' : r.entry_type === 'retracted' ? 'entfernt' : describeSets(r.sets)}`;
      case 'session':
        return `Training ${r.plan ?? ''} vom ${r.workout_date}: ${r.status === 'retracted' ? 'zurückgezogen' : r.ended_at ? 'beendet' : 'gestartet'}`;
      case 'comment':
        return `${r.exercise_id}: ${r.text ?? '(gelöscht)'}`;
      case 'plan':
        return `Training ${r.plan}${r.removed ? ' entfernt' : ''}`;
    }
  }
</script>

{#if device.storeError}
  <div class="alert" role="alert">
    <p class="title">Gerätespeicher</p>
    <p>{device.storeError}</p>
  </div>
{/if}

{#if device.restored}
  <div class="alert" role="alert">
    <p class="title">Server zurückgesetzt</p>
    <p>
      Der Server hat einen älteren Stand als dieses Gerät, vermutlich aus einem Backup. Die App zeigt weiter deinen Stand und
      sendet nichts, bis du ihn wiederherstellst. Sichere vorher am besten einen Export.
    </p>
    <div class="actions">
      <button type="button" onclick={onexport}>Exportieren</button>
      <button type="button" class="strong" disabled={device.syncing} onclick={() => recover()}>
        {device.syncing ? 'Stellt wieder her …' : 'Auf dem Server wiederherstellen'}
      </button>
    </div>
  </div>
{/if}

{#if device.rejected.length > 0}
  <div class="alert" role="alert">
    <p class="title">{device.rejected.length === 1 ? 'Ein Eintrag wurde' : `${device.rejected.length} Einträge wurden`} vom Server abgelehnt</p>
    <p>Sie bleiben auf diesem Gerät und sind in jedem Export enthalten.</p>
    <details>
      <summary>Abgelehnte Einträge zeigen</summary>
      <ul>
        {#each device.rejected as item (item.id)}
          <li>{TYPES[item.record.type]}: {describe(item.record)} <span class="reason">(Grund: {item.reason})</span></li>
        {/each}
      </ul>
    </details>
  </div>
{/if}

{#if device.logging && device.persisted === false}
  <div class="alert" role="alert">
    <p class="title">Speicher nicht dauerhaft</p>
    <p>
      Der Browser darf die Daten dieser App löschen, etwa bei wenig Speicherplatz. Noch nicht gesendete Einträge gingen dann
      verloren. Installiere die App auf dem Startbildschirm, damit der Browser den Speicher behält.
    </p>
  </div>
{/if}

<style>
  .alert {
    margin-block: 1.5rem 2rem;
    padding: 0.9rem 1rem;
    border-left: 4px solid var(--warn);
    border-radius: 0 10px 10px 0;
    background: var(--raised);
    font-size: var(--step--1);
  }

  .title {
    color: var(--warn);
    font-size: var(--step-0);
    font-weight: 750;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin-top: 0.75rem;
  }

  button {
    min-height: var(--control);
    padding: 0 1rem;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-m);
    background: transparent;
    font-size: var(--text-s);
    font-weight: 600;
    cursor: pointer;
  }

  .strong {
    border-color: var(--warn);
    color: var(--warn);
  }

  details {
    margin-top: 0.5rem;
  }

  summary {
    cursor: pointer;
    color: var(--ink-2);
  }

  ul {
    margin-top: 0.5rem;
    display: grid;
    gap: 0.35rem;
  }

  .reason {
    color: var(--ink-3);
  }
</style>
