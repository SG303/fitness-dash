<script lang="ts">
  import { AuthApiError, login, setupAccount } from '../lib/auth.svelte';
  import { i18n } from '../lib/i18n';

  let {
    mode,
    heading = null,
    note = null,
    laterLabel = null,
    onlater = null,
    onsuccess,
    idPrefix = 'auth',
  }: {
    mode: 'setup' | 'login';
    heading?: string | null;
    note?: string | null;
    laterLabel?: string | null;
    onlater?: (() => void) | null;
    onsuccess: () => void;
    idPrefix?: string;
  } = $props();

  let code = $state('');
  let username = $state('');
  let password = $state('');
  let repeat = $state('');
  let submitting = $state(false);
  let errorCode = $state<string | null>(null);
  let retryAfter = $state<number | null>(null);

  const t = $derived(i18n.t);

  const errorText = $derived.by(() => {
    if (!errorCode) return null;
    if (errorCode === 'rate_limited') return t.auth.errors.rate_limited(retryAfter);
    const map = t.auth.errors as Record<string, unknown>;
    const msg = map[errorCode];
    return typeof msg === 'string' ? msg : t.auth.errors.generic;
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (submitting) return;
    errorCode = null;
    retryAfter = null;

    if (mode === 'setup') {
      if (password.length < 10) {
        errorCode = 'invalid_password';
        return;
      }
      if (password !== repeat) {
        errorCode = 'password_mismatch';
        return;
      }
    }

    submitting = true;
    try {
      if (mode === 'setup') {
        await setupAccount(code.trim(), username.trim(), password);
      } else {
        await login(username.trim(), password);
      }
      code = '';
      password = '';
      repeat = '';
      onsuccess();
    } catch (e) {
      if (e instanceof AuthApiError) {
        errorCode = e.code;
        retryAfter = e.retryAfterSec;
      } else {
        errorCode = 'network';
      }
    } finally {
      submitting = false;
    }
  }
</script>

<form class="auth-form" onsubmit={submit} novalidate>
  {#if heading}
    <h2 class="form-title">{heading}</h2>
  {/if}
  {#if note}
    <p class="form-note">{note}</p>
  {/if}

  {#if mode === 'setup'}
    <div class="field">
      <label for="{idPrefix}-code">{t.auth.codeLabel}</label>
      <input
        id="{idPrefix}-code"
        type="text"
        autocomplete="one-time-code"
        autocapitalize="off"
        spellcheck="false"
        required
        bind:value={code}
      />
    </div>
  {/if}

  <div class="field">
    <label for="{idPrefix}-user">{t.auth.usernameLabel}</label>
    <input
      id="{idPrefix}-user"
      type="text"
      autocomplete="username"
      autocapitalize="off"
      spellcheck="false"
      required
      bind:value={username}
    />
  </div>

  <div class="field">
    <label for="{idPrefix}-pass">{t.auth.passwordLabel}</label>
    <input
      id="{idPrefix}-pass"
      type="password"
      autocomplete={mode === 'setup' ? 'new-password' : 'current-password'}
      required
      bind:value={password}
    />
    {#if mode === 'setup'}
      <p class="hint">{t.auth.passwordHint}</p>
    {/if}
  </div>

  {#if mode === 'setup'}
    <div class="field">
      <label for="{idPrefix}-repeat">{t.auth.passwordRepeatLabel}</label>
      <input id="{idPrefix}-repeat" type="password" autocomplete="new-password" required bind:value={repeat} />
    </div>
  {/if}

  {#if errorText}
    <p class="error" role="alert">{errorText}</p>
  {/if}

  <div class="actions">
    <button type="submit" class="primary" disabled={submitting}>
      {#if mode === 'setup'}
        {submitting ? t.auth.settingUpBtn : t.auth.setupBtn}
      {:else}
        {submitting ? t.auth.loggingInBtn : t.auth.loginBtn}
      {/if}
    </button>
    {#if onlater}
      <button type="button" class="link" onclick={onlater} disabled={submitting}>
        {laterLabel ?? t.auth.laterBtn}
      </button>
    {/if}
  </div>
</form>

<style>
  .auth-form {
    display: grid;
    gap: 0.9rem;
    max-width: 24rem;
  }

  .form-title {
    font-size: var(--text-l);
    font-weight: 600;
  }

  .form-note {
    color: var(--soft);
    font-size: var(--text-s);
    line-height: var(--leading-read);
  }

  .field {
    display: grid;
    gap: 0.35rem;
  }

  label {
    font-size: var(--text-s);
    font-weight: 500;
    color: var(--ink);
  }

  input {
    width: 100%;
    min-width: 0;
    min-height: var(--control);
    padding: 0 0.75rem;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-s);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
  }

  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .hint {
    color: var(--soft);
    font-size: var(--text-xs);
  }

  .error {
    color: var(--critical);
    font-size: var(--text-s);
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem 1rem;
    margin-top: 0.25rem;
  }

  .primary {
    min-height: var(--control);
    padding: 0 1.25rem;
    border: 0;
    border-radius: var(--radius-m);
    background: var(--fill);
    color: var(--fill-on);
    font-size: var(--text-s);
    font-weight: 600;
    cursor: pointer;
  }

  .primary:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .link {
    min-height: var(--control);
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--soft);
    font-size: var(--text-s);
    font-weight: 500;
    text-decoration: underline;
    text-decoration-color: var(--soft);
    text-underline-offset: 4px;
    cursor: pointer;
  }
</style>
