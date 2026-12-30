<script lang="ts">
  import { AuthApiError, auth, changePassword, logout, revokeOtherSessions } from '../lib/auth.svelte';
  import { device, sync } from '../lib/device.svelte';
  import { formatTimestamp } from '../lib/format';
  import { i18n, setLang, type Lang } from '../lib/i18n';
  import AuthForm from './AuthForm.svelte';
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
    onsignedIn,
    onsignedOut,
  }: {
    version: string;
    updatedAt: string | null;
    timeZone: string | null;
    loading: boolean;
    hasWeight: boolean;
    onreload: () => void;
    onexport: () => void;
    onsignedIn: () => void;
    onsignedOut: () => Promise<void>;
  } = $props();

  const t = $derived(i18n.t);
  const LANGS: Lang[] = ['de', 'en'];
  const tz = $derived(timeZone ?? 'Europe/Zurich');

  // Account action states (kept across language changes).
  let pwOpen = $state(false);
  let currentPassword = $state('');
  let newPassword = $state('');
  let repeatPassword = $state('');
  let pwBusy = $state(false);
  let pwErrorCode = $state<string | null>(null);
  let pwSaved = $state(false);

  let revokeBusy = $state(false);
  let revokedCount = $state<number | null>(null);
  let accountErrorCode = $state<string | null>(null);

  let logoutBusy = $state(false);
  let confirmLogout = $state(false);

  const pwErrorText = $derived.by(() => {
    if (!pwErrorCode) return null;
    const map = t.auth.errors as Record<string, unknown>;
    const msg = map[pwErrorCode];
    return typeof msg === 'string' ? msg : t.auth.errors.generic;
  });

  const accountErrorText = $derived.by(() => {
    if (!accountErrorCode) return null;
    const map = t.auth.errors as Record<string, unknown>;
    const msg = map[accountErrorCode];
    return typeof msg === 'string' ? msg : t.auth.errors.generic;
  });

  async function submitPassword(event: SubmitEvent) {
    event.preventDefault();
    if (pwBusy) return;
    pwErrorCode = null;
    pwSaved = false;
    if (newPassword.length < 10) {
      pwErrorCode = 'invalid_password';
      return;
    }
    if (newPassword !== repeatPassword) {
      pwErrorCode = 'password_mismatch';
      return;
    }
    pwBusy = true;
    try {
      await changePassword(currentPassword, newPassword);
      currentPassword = '';
      newPassword = '';
      repeatPassword = '';
      pwSaved = true;
      pwOpen = false;
    } catch (e) {
      pwErrorCode = e instanceof AuthApiError ? e.code : 'network';
    } finally {
      pwBusy = false;
    }
  }

  async function handleRevokeOthers() {
    if (revokeBusy) return;
    revokeBusy = true;
    accountErrorCode = null;
    revokedCount = null;
    try {
      revokedCount = await revokeOtherSessions();
    } catch (e) {
      accountErrorCode = e instanceof AuthApiError ? e.code : 'network';
    } finally {
      revokeBusy = false;
    }
  }

  async function startLogout() {
    if (logoutBusy) return;
    logoutBusy = true;
    accountErrorCode = null;
    try {
      // Try flushing unsent records before warning or clearing local device state.
      if (device.outbox.length > 0 && !auth.expired) {
        await sync();
      }
      if (device.outbox.length > 0 || device.draft !== null) {
        confirmLogout = true;
        return;
      }
      await completeLogout();
    } finally {
      logoutBusy = false;
    }
  }

  async function completeLogout() {
    logoutBusy = true;
    accountErrorCode = null;
    try {
      await logout();
      confirmLogout = false;
      pwOpen = false;
      pwSaved = false;
      revokedCount = null;
      await onsignedOut();
    } catch (e) {
      accountErrorCode = e instanceof AuthApiError ? e.code : 'network';
    } finally {
      logoutBusy = false;
    }
  }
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

  {#if auth.loaded}
    <div class="group">
      <h2 class="label">{t.more.accountTitle}</h2>

      {#if auth.setupRequired}
        <AuthForm
          mode="setup"
          note={`${t.auth.setupNote} ${!auth.authRequired ? t.auth.setupOptionalNote : ''}`.trim()}
          onsuccess={onsignedIn}
          idPrefix="more-setup"
        />
      {:else if !auth.authenticated}
        <AuthForm
          mode="login"
          note={auth.authRequired ? t.auth.loginNote : t.auth.loginOptionalNote}
          onsuccess={onsignedIn}
          idPrefix="more-login"
        />
      {:else}
        <p class="note">
          {t.auth.signedInAs(auth.username ?? '')}
          {auth.authRequired ? t.auth.requiredStatus : t.auth.optionalStatus}
        </p>

        {#if pwSaved}
          <p class="ok" role="status">{t.auth.passwordChanged}</p>
        {/if}
        {#if revokedCount !== null}
          <p class="ok" role="status">{t.auth.revokedOthers(revokedCount)}</p>
        {/if}
        {#if accountErrorText}
          <p class="error" role="alert">{accountErrorText}</p>
        {/if}

        {#if pwOpen}
          <form class="subform" onsubmit={submitPassword} novalidate>
            <div class="field">
              <label for="pw-cur">{t.auth.currentPasswordLabel}</label>
              <input id="pw-cur" type="password" autocomplete="current-password" required bind:value={currentPassword} />
            </div>
            <div class="field">
              <label for="pw-new">{t.auth.newPasswordLabel}</label>
              <input id="pw-new" type="password" autocomplete="new-password" required bind:value={newPassword} />
              <p class="hint">{t.auth.passwordHint}</p>
            </div>
            <div class="field">
              <label for="pw-rep">{t.auth.newPasswordRepeatLabel}</label>
              <input id="pw-rep" type="password" autocomplete="new-password" required bind:value={repeatPassword} />
            </div>
            {#if pwErrorText}
              <p class="error" role="alert">{pwErrorText}</p>
            {/if}
            <div class="actions">
              <button type="submit" class="primary" disabled={pwBusy}>
                {pwBusy ? t.auth.savingPasswordBtn : t.auth.changePasswordBtn}
              </button>
              <button
                type="button"
                class="link"
                disabled={pwBusy}
                onclick={() => {
                  pwOpen = false;
                  pwErrorCode = null;
                }}
              >
                {t.common.cancel}
              </button>
            </div>
          </form>
        {/if}

        {#if confirmLogout}
          <div class="warn-box" role="alert">
            <p class="warn-title">{t.auth.logoutWarnTitle}</p>
            <p class="note">{t.auth.logoutWarnBody(device.outbox.length, device.draft !== null)}</p>
            <div class="actions">
              <button type="button" class="outline" onclick={onexport}>{t.more.exportBtn}</button>
              <button type="button" class="danger" onclick={completeLogout} disabled={logoutBusy}>
                {logoutBusy ? t.auth.loggingOutBtn : t.auth.logoutForceBtn}
              </button>
              <button type="button" class="link" onclick={() => (confirmLogout = false)} disabled={logoutBusy}>
                {t.common.cancel}
              </button>
            </div>
          </div>
        {:else}
          <div class="actions">
            {#if !pwOpen}
              <button type="button" class="outline" onclick={() => { pwOpen = true; pwSaved = false; }}>
                {t.auth.changePasswordTitle}
              </button>
            {/if}
            <button type="button" class="outline" onclick={handleRevokeOthers} disabled={revokeBusy}>
              {revokeBusy ? t.auth.revokingOthersBtn : t.auth.revokeOthersBtn}
            </button>
            <button type="button" class="outline" onclick={startLogout} disabled={logoutBusy}>
              {logoutBusy ? t.auth.loggingOutBtn : t.auth.logoutBtn}
            </button>
          </div>
        {/if}
      {/if}
    </div>
  {/if}

  {#if auth.backup}
    <div class="group">
      <h2 class="label">{t.more.backupsTitle}</h2>
      {#if !auth.backup.ok}
        <p class="error" role="status">{t.more.backupsFailed(auth.backup.error ?? 'error')}</p>
        {#if auth.backup.lastBackupAt}
          <p class="note">{t.more.backupsOk(formatTimestamp(auth.backup.lastBackupAt, tz), auth.backup.count, auth.backup.keep)}</p>
        {:else}
          <p class="note">{t.more.backupsCount(auth.backup.count, auth.backup.keep)}</p>
        {/if}
      {:else if auth.backup.lastBackupAt}
        <p class="note">{t.more.backupsOk(formatTimestamp(auth.backup.lastBackupAt, tz), auth.backup.count, auth.backup.keep)}</p>
      {:else}
        <p class="note">{t.more.backupsNone}</p>
      {/if}
    </div>
  {/if}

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

  .hint {
    color: var(--soft);
    font-size: var(--text-xs);
  }

  .ok {
    color: var(--good);
    font-size: var(--text-s);
  }

  .error {
    color: var(--critical);
    font-size: var(--text-s);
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

  .subform {
    display: grid;
    gap: 0.85rem;
    max-width: 24rem;
    margin-top: 0.25rem;
  }

  .field {
    display: grid;
    gap: 0.35rem;
  }

  .field label {
    font-size: var(--text-s);
    font-weight: 500;
  }

  .field input {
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

  .warn-box {
    display: grid;
    gap: 0.65rem;
    padding: 1rem;
    border-left: 3px solid var(--warn);
    border-radius: 0 var(--radius-s) var(--radius-s) 0;
    background: var(--surface);
    max-width: var(--measure);
  }

  .warn-title {
    font-size: var(--text-s);
    font-weight: 600;
    color: var(--ink);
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
    align-items: center;
    gap: 0.5rem 0.75rem;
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

  .danger {
    min-height: var(--control);
    padding: 0 1rem;
    border: 1px solid var(--critical);
    border-radius: var(--radius-m);
    background: transparent;
    color: var(--critical);
    font-size: var(--text-s);
    font-weight: 600;
    cursor: pointer;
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

  .primary:disabled,
  .outline:disabled,
  .danger:disabled,
  .link:disabled {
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
