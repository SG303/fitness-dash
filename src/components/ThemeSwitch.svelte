<script lang="ts">
  import { onMount } from 'svelte';
  import { applyTheme, loadTheme, onSystemChange, onThemeChange, saveTheme, type Theme } from '../lib/theme';

  const OPTIONS: { value: Theme; label: string }[] = [
    { value: 'system', label: 'System' },
    { value: 'light', label: 'Hell' },
    { value: 'dark', label: 'Dunkel' },
  ];

  let theme = $state<Theme>(loadTheme());

  function choose(value: Theme) {
    theme = value;
    saveTheme(value);
    applyTheme(value);
  }

  onMount(() => {
    const offSystem = onSystemChange(() => applyTheme(theme));
    const offTheme = onThemeChange((next) => (theme = next));
    return () => {
      offSystem();
      offTheme();
    };
  });
</script>

<div class="switch" role="group" aria-label="Darstellung">
  {#each OPTIONS as option (option.value)}
    <button type="button" aria-pressed={theme === option.value} onclick={() => choose(option.value)}>
      {option.label}
    </button>
  {/each}
</div>

<style>
  .switch {
    display: flex;
    flex-wrap: wrap;
    gap: 1.25rem;
    border-bottom: 1px solid var(--line);
  }

  button {
    min-height: var(--control);
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--soft);
    font-size: var(--text-s);
    font-weight: 500;
    cursor: pointer;
  }

  button:hover {
    color: var(--ink);
  }

  button[aria-pressed='true'] {
    color: var(--ink);
    font-weight: 600;
    box-shadow: inset 0 -3px 0 var(--accent);
  }
</style>
