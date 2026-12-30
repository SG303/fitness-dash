<script lang="ts">
  import { device, recover } from '../lib/device.svelte';
  import { localizeSets } from '../lib/format';
  import { i18n } from '../lib/i18n';
  import { describeSets } from '../lib/model';
  import type { LogRecord } from '../lib/records';

  /** Problems with the device store or the server that need attention. Shown prominently, never hidden. */
  let { onexport }: { onexport: () => void } = $props();
  const t = $derived(i18n.t);

  function describe(r: LogRecord): string {
    switch (r.type) {
      case 'entry':
        return `${r.exercise_name ?? r.exercise_id}, ${r.workout_date}: ${
          r.entry_type === 'reported_skip'
            ? t.alerts.entrySkipped
            : r.entry_type === 'retracted'
              ? t.alerts.entryRetracted
              : localizeSets(describeSets(r.sets), i18n.lang)
        }`;
      case 'session':
        return t.alerts.sessionFrom(
          r.plan ?? '',
          r.workout_date,
          r.status === 'retracted' ? t.alerts.sessionRetracted : r.ended_at ? t.alerts.sessionEnded : t.alerts.sessionStarted,
        );
      case 'comment':
        return `${r.exercise_id}: ${r.text ?? t.alerts.commentDeleted}`;
      case 'plan':
        return `${t.common.workout(r.plan)}${r.removed ? t.alerts.planRemoved : ''}`;
    }
  }
</script>

{#if device.storeError}
  <div class="alert" role="alert">
    <p class="title">{t.alerts.storageTitle}</p>
    <p>{device.storeError}</p>
  </div>
{/if}

{#if device.restored}
  <div class="alert" role="alert">
    <p class="title">{t.alerts.restoredTitle}</p>
    <p>{t.alerts.restoredBody}</p>
    <div class="actions">
      <button type="button" onclick={onexport}>{t.more.exportBtn}</button>
      <button type="button" class="strong" disabled={device.syncing} onclick={() => recover()}>
        {device.syncing ? t.alerts.restoringBtn : t.alerts.restoreBtn}
      </button>
    </div>
  </div>
{/if}

{#if device.rejected.length > 0}
  <div class="alert" role="alert">
    <p class="title">{t.alerts.rejectedTitle(device.rejected.length)}</p>
    <p>{t.alerts.rejectedBody}</p>
    <details>
      <summary>{t.alerts.rejectedToggle}</summary>
      <ul>
        {#each device.rejected as item (item.id)}
          <li>{t.alerts.recordTypes[item.record.type]}: {describe(item.record)} <span class="reason">{t.alerts.reason(item.reason)}</span></li>
        {/each}
      </ul>
    </details>
  </div>
{/if}

{#if device.logging && device.persisted === false}
  <div class="alert" role="alert">
    <p class="title">{t.alerts.notPersistedTitle}</p>
    <p>{t.alerts.notPersistedBody}</p>
  </div>
{/if}

<style>
  .alert {
    margin-block: 1.25rem 1.75rem;
    padding: 0.9rem 1rem;
    border-left: 4px solid var(--warn);
    border-radius: 0 var(--radius-m) var(--radius-m) 0;
    background: var(--surface);
    font-size: var(--text-s);
  }

  .title {
    color: var(--warn);
    font-size: var(--text-m);
    font-weight: 600;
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
    color: var(--soft);
  }

  ul {
    margin-top: 0.5rem;
    display: grid;
    gap: 0.35rem;
  }

  .reason {
    color: var(--soft);
  }
</style>
