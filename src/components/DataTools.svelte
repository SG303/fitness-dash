<script lang="ts">
  import { importText } from '../lib/device.svelte';
  import { i18n } from '../lib/i18n';

  /** Export and import of everything this device knows, in settings. */
  let { onexport }: { onexport: () => void } = $props();

  let input = $state<HTMLInputElement | null>(null);
  let message = $state<string | null>(null);
  const t = $derived(i18n.t);

  async function pick(event: Event & { currentTarget: HTMLInputElement }) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    try {
      const { rejected, draft } = await importText(await file.text());
      message = rejected === 0 && !draft ? t.more.importNothing : t.more.importDone(rejected, draft);
    } catch (e) {
      message = e instanceof SyntaxError ? t.more.importInvalidJson : e instanceof Error ? e.message : String(e);
    }
  }
</script>

<div class="tools">
  <button type="button" onclick={onexport}>{t.more.exportBtn}</button>
  <button type="button" onclick={() => input?.click()}>{t.more.importBtn}</button>
  <input bind:this={input} type="file" accept="application/json,.json" hidden onchange={pick} />
  {#if message}<p class="message" role="status">{message}</p>{/if}
</div>

<style>
  .tools {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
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

  .message {
    flex-basis: 100%;
    color: var(--soft);
    font-size: var(--text-s);
  }
</style>
