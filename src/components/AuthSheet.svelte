<script lang="ts">
  import { auth } from '../lib/auth.svelte';
  import { i18n } from '../lib/i18n';
  import AuthForm from './AuthForm.svelte';

  let {
    canDismiss = true,
    onclose,
    onsuccess,
  }: {
    canDismiss?: boolean;
    onclose: () => void;
    onsuccess: () => void;
  } = $props();

  const t = $derived(i18n.t);
  const mode = $derived(auth.setupRequired ? 'setup' : 'login');

  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && canDismiss) onclose();
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div class="backdrop" role="dialog" aria-modal="true" aria-labelledby="auth-sheet-title">
  <div class="sheet">
    <h1 id="auth-sheet-title" class="sheet-title">
      {mode === 'setup' ? t.auth.setupTitle : auth.expired ? t.auth.expiredTitle : t.auth.loginTitle}
    </h1>
    <AuthForm
      {mode}
      note={mode === 'setup' ? t.auth.setupNote : auth.expired ? t.auth.expiredNote : t.auth.loginNote}
      onlater={canDismiss ? onclose : null}
      {onsuccess}
      idPrefix="sheet"
    />
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 40;
    display: grid;
    place-items: end center;
    padding: 1rem;
    background: rgb(0 0 0 / 0.48);
  }

  .sheet {
    width: 100%;
    max-width: 26rem;
    max-height: 90dvh;
    overflow-y: auto;
    padding: 1.5rem;
    border-radius: 20px;
    border: 1px solid var(--line);
    background: var(--bg);
    box-shadow: var(--shadow);
  }

  .sheet-title {
    margin-bottom: 0.75rem;
    font-size: var(--text-xl);
    font-weight: 600;
    letter-spacing: var(--tracking-heading);
  }

  @media (min-width: 640px) {
    .backdrop {
      place-items: center;
    }
  }
</style>
