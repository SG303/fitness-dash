<script lang="ts">
  import { device } from '../lib/device.svelte';
  import { formatTimestamp } from '../lib/format';
  import DataTools from './DataTools.svelte';
  import ThemeSwitch from './ThemeSwitch.svelte';

  let {
    version,
    updatedAt,
    timeZone,
    loading,
    hasWeight,
    onreload,
    onexport,
  }: {
    version: string;
    updatedAt: string | null;
    timeZone: string | null;
    loading: boolean;
    hasWeight: boolean;
    onreload: () => void;
    onexport: () => void;
  } = $props();
</script>

<section class="more" aria-labelledby="more-title">
  <h1 id="more-title" class="headline" tabindex="-1">Einstellungen</h1>

  <div class="group">
    <h2 class="label">Darstellung</h2>
    <p class="note">Folgt dem Gerät oder bleibt fest hell oder dunkel.</p>
    <ThemeSwitch />
  </div>

  {#if device.logging || device.hasLocalData}
    <div class="group">
      <h2 class="label">Daten</h2>
      <p class="note">
        Sichere eine vollständige Kopie als JSON oder spiele eine Gerätesicherung (Export) wieder ein.
      </p>
      <DataTools {onexport} />
    </div>
  {/if}

  <div class="group">
    <h2 class="label">Withings</h2>
    <p class="note">
      {hasWeight
        ? 'Gewichtsmessungen werden automatisch aus dem Withings-Dienst übernommen.'
        : 'Optionaler Dienst für Körpergewicht von einer Withings-Waage.'}
    </p>
    <p><a class="ext" href="/withings/">Withings-Verbindung prüfen</a></p>
  </div>

  <div class="group">
    <h2 class="label">Datenstand</h2>
    <p class="note">
      {updatedAt && timeZone ? `Zuletzt aktualisiert: ${formatTimestamp(updatedAt, timeZone)}` : 'Noch kein Datenstand geladen.'}
    </p>
    <div class="actions">
      <button type="button" class="outline" onclick={onreload} disabled={loading}>
        {loading ? 'Lädt …' : 'Neu laden'}
      </button>
    </div>
  </div>

  <p class="version">Fitness-Dash v{version}</p>
</section>

<style>
  .more {
    display: grid;
    gap: 2rem;
  }

  .group {
    display: grid;
    gap: 0.65rem;
    padding-top: 1.5rem;
    border-top: 1px solid var(--line);
  }

  .label {
    font-size: var(--text-l);
    font-weight: 600;
  }

  .note {
    color: var(--soft);
    font-size: var(--text-s);
    max-width: var(--measure);
  }

  .ext {
    display: inline-flex;
    align-items: center;
    min-height: var(--control);
    color: var(--ink);
    font-size: var(--text-s);
    text-decoration: underline;
    text-decoration-color: var(--soft);
    text-underline-offset: 4px;
  }

  .ext:hover {
    text-decoration-color: currentColor;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .outline {
    min-height: var(--control);
    padding: 0 1rem;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-m);
    background: transparent;
    font-size: var(--text-s);
    font-weight: 600;
    cursor: pointer;
  }

  .outline:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .version {
    padding-top: 1.5rem;
    border-top: 1px solid var(--line);
    color: var(--soft);
    font-size: var(--text-s);
  }
</style>
