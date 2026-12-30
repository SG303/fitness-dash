<script lang="ts">
  import { device } from '../lib/device.svelte';
  import { formatTimestamp } from '../lib/format';
  import { i18n, setLang, type Lang } from '../lib/i18n';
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

  const t = $derived(i18n.t);
  const LANGS: Lang[] = ['de', 'en'];
</script>

<section class="more" aria-labelledby="more-title">
  <h1 id="more-title" class="headline" tabindex="-1">{t.more.title}</h1>

  <div class="group">
    <h2 class="label">{t.theme.label}</h2>
    <p class="note">{t.theme.note}</p>
    <ThemeSwitch />
  </div>

  <div class="group">
    <h2 class="label">{t.lang.label}</h2>
    <p class="note">{t.lang.note}</p>
    <div class="switch" role="group" aria-label={t.lang.label}>
      {#each LANGS as code (code)}
        <button type="button" aria-pressed={i18n.lang === code} onclick={() => setLang(code)}>
          {t.lang[code]}
        </button>
      {/each}
    </div>
  </div>

  {#if device.logging || device.hasLocalData}
    <div class="group">
      <h2 class="label">{t.more.dataTitle}</h2>
      <p class="note">{t.more.dataNote}</p>
      <DataTools {onexport} />
    </div>
  {/if}

  <div class="group">
    <h2 class="label">{t.more.withingsTitle}</h2>
    <p class="note">{hasWeight ? t.more.withingsActive : t.more.withingsOptional}</p>
    <p><a class="ext" href="/withings/">{t.more.withingsLink}</a></p>
  </div>

  <div class="group">
    <h2 class="label">{t.more.statusTitle}</h2>
    <p class="note">
      {updatedAt && timeZone ? t.more.statusAt(formatTimestamp(updatedAt, timeZone)) : t.more.statusNone}
    </p>
    <div class="actions">
      <button type="button" class="outline" onclick={onreload} disabled={loading}>
        {loading ? t.common.loading : t.common.reload}
      </button>
    </div>
  </div>

  <p class="version">{t.appName} v{version}</p>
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

  .switch {
    display: flex;
    flex-wrap: wrap;
    gap: 1.25rem;
    border-bottom: 1px solid var(--line);
  }

  .switch button {
    min-height: var(--control);
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--soft);
    font-size: var(--text-s);
    font-weight: 500;
    cursor: pointer;
  }

  .switch button:hover {
    color: var(--ink);
  }

  .switch button[aria-pressed='true'] {
    color: var(--ink);
    font-weight: 600;
    box-shadow: inset 0 -3px 0 var(--accent);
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
