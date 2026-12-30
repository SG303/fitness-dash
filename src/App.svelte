<script lang="ts">
  import { onMount, tick } from 'svelte';
  import {
    ClipboardList,
    Ellipsis,
    House,
    Moon,
    PersonStanding,
    Scale,
    Settings2,
    Sun,
    SunMoon,
  } from '@lucide/svelte';
  import pkg from '../package.json';
  import { auth, closePrompt, fetchBackupStatus, fetchSession, markExpired, openPrompt } from './lib/auth.svelte';
  import { todayIn } from './lib/dates';
  import { HttpStatusError, checkHealth, clearLocalData, device, exportText, init, record, refresh, sync, watch } from './lib/device.svelte';
  import { formatTimestamp } from './lib/format';
  import { i18n } from './lib/i18n';
  import { DataError, buildModel, buildWeight, nameOf, parseData, parseWeightData, type Model, type WeightModel } from './lib/model';
  import { applyTheme, loadTheme, onSystemChange, onThemeChange, saveTheme, type Theme } from './lib/theme';
  import { isStale, startWorkout, storeDerivedPlans } from './lib/training';
  import type { RawData } from './lib/types';
  import AuthForm from './components/AuthForm.svelte';
  import AuthSheet from './components/AuthSheet.svelte';
  import DataTools from './components/DataTools.svelte';
  import DeviceAlerts from './components/DeviceAlerts.svelte';
  import Logo from './components/Logo.svelte';
  import MorePage from './components/MorePage.svelte';
  import MuscleMap from './components/MuscleMap.svelte';
  import PlanEditor from './components/PlanEditor.svelte';
  import StalePrompt from './components/StalePrompt.svelte';
  import StartPage from './components/StartPage.svelte';
  import TrainingPage from './components/TrainingPage.svelte';
  import WeightPage from './components/WeightPage.svelte';

  const VERSION = pkg.version;
  const TIMEOUT_MS = 8000;
  /** Legacy cache of the training file from before the device store; read once as a fallback. */
  const CACHE_KEY = 'fitness-dash:data';
  /** Weight from the optional Withings service; 404 when it is not set up. */
  const WEIGHT_URL = '/data/gewichtsdaten.json';
  const WEIGHT_CACHE_KEY = 'fitness-dash:weight';
  /** Pages of their own at these hashes, so back gestures, bookmarks and reloads work. */
  const HOME_HASH = '#';
  const MAP_HASH = '#muskelkarte';
  const WEIGHT_HASH = '#gewicht';
  const TRAINING_HASH = '#training';
  const PLANS_HASH = '#plaene';
  const MORE_HASH = '#mehr';
  type Page = 'home' | 'map' | 'weight' | 'training' | 'plans' | 'more';
  const HASHES: Record<string, Page> = {
    [MAP_HASH]: 'map',
    [WEIGHT_HASH]: 'weight',
    [TRAINING_HASH]: 'training',
    [PLANS_HASH]: 'plans',
    [MORE_HASH]: 'more',
  };
  const pageFor = (hash: string): Page => HASHES[hash] ?? 'home';
  const FOCUS: Record<Page, string> = {
    home: '#inhalt',
    map: '#map-title',
    weight: '#weight-title',
    training: '#training-title',
    plans: '#plans-title',
    more: '#more-title',
  };
  const THEME_ORDER: Theme[] = ['system', 'light', 'dark'];

  let model = $state.raw<Model | null>(null);
  let data = $state.raw<RawData | null>(null);
  let error = $state<string | null>(null);
  let loading = $state(true);
  let lastBody = '';
  let lastToday = '';
  let weight = $state<WeightModel | null>(null);
  let lastWeightBody = '';
  let lastWeightToday = '';
  let staleDismissed = $state(false);
  let startFailed = $state<string | null>(null);
  let editingWorkout = $state(false);
  let theme = $state<Theme>(loadTheme());

  let page = $state<Page>(pageFor(location.hash));
  /** Opened from the start page in this session: "Zurück" can then go back in the history. */
  let openedFromHome = false;
  let homeScroll = 0;

  const t = $derived(i18n.t);

  async function route() {
    const next = pageFor(location.hash);
    if (next === page) return;
    if (page === 'home') {
      homeScroll = window.scrollY;
      openedFromHome = true;
    }
    if (next !== 'home') editingWorkout = false;
    page = next;
    if (next !== 'more' && model === null && !loading && !(auth.authRequired && !auth.authenticated)) {
      void load();
    }
    await tick();
    window.scrollTo(0, next === 'home' ? homeScroll : 0);
    document.querySelector<HTMLElement>(FOCUS[next])?.focus({ preventScroll: true });
  }

  function goHome() {
    if (openedFromHome) {
      history.back();
    } else {
      // Opened directly (bookmark or reload): replace the entry instead of leaving the app.
      history.replaceState(null, '', location.pathname + location.search);
      void route();
    }
  }

  function open(hash: string) {
    location.hash = hash;
  }

  function cycleTheme() {
    const next = THEME_ORDER[(THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length];
    theme = next;
    saveTheme(next);
    applyTheme(next);
  }

  const hasWeight = $derived((weight?.days.length ?? 0) > 0);
  const canLog = $derived(device.logging && !device.storeError && data !== null);
  const stale = $derived(device.draft !== null && !staleDismissed && isStale(device.draft, new Date()));
  const locked = $derived(auth.loaded && auth.authRequired && !auth.authenticated && model === null);
  const focusMode = $derived(page === 'training' || editingWorkout || locked);
  const startAction = $derived(
    device.draft
      ? { label: t.start.continuePlan(device.draft.session.plan ?? ''), onclick: () => open(TRAINING_HASH) }
      : canLog && model?.next
        ? { label: t.start.startPlan(model.next.plan), onclick: start }
        : null,
  );

  const navItems = $derived([
    { id: 'home' as Page, href: HOME_HASH, label: t.nav.start, mobile: t.nav.start, icon: House },
    { id: 'map' as Page, href: MAP_HASH, label: t.nav.muscles, mobile: t.nav.musclesShort, icon: PersonStanding },
    ...(hasWeight ? [{ id: 'weight' as Page, href: WEIGHT_HASH, label: t.nav.weight, mobile: t.nav.weight, icon: Scale }] : []),
    ...(canLog ? [{ id: 'plans' as Page, href: PLANS_HASH, label: t.nav.plans, mobile: t.nav.plans, icon: ClipboardList }] : []),
  ]);

  $effect(() => {
    document.title = t.titles[page];
  });

  // The view follows the device store: confirmed file plus unsent records.
  $effect(() => {
    const view = device.view;
    if (view === null) return;
    try {
      show(view);
    } catch (e) {
      error = e instanceof DataError ? e.message : i18n.t.errors.invalidJsonShort;
    }
  });

  /** Builds the view from a JSON body; skips the work when nothing changed. */
  function show(body: string) {
    const parsed = parseData(JSON.parse(body));
    const today = todayIn(parsed.timezone);
    if (body !== lastBody || today !== lastToday) {
      data = parsed;
      model = buildModel(parsed, today);
      lastBody = body;
      lastToday = today;
    }
  }

  function showWeight(body: string) {
    const parsed = parseWeightData(JSON.parse(body));
    const today = todayIn(parsed.timezone);
    if (body !== lastWeightBody || today !== lastWeightToday) {
      weight = buildWeight(parsed, today);
      lastWeightBody = body;
      lastWeightToday = today;
    }
  }

  // The last good weight file stays on the device, so the app opens instantly and works offline.
  function readCache(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function writeCache(key: string, body: string | null) {
    try {
      if (body === null) localStorage.removeItem(key);
      else localStorage.setItem(key, body);
    } catch {
      // Storage full or disabled: the app still works, just not offline.
    }
  }

  /** The weight is optional and independent: its errors never touch the training view. */
  async function loadWeight() {
    try {
      const response = await fetch(WEIGHT_URL, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.status === 401) {
        markExpired(false);
        return;
      }
      if (response.status === 404) {
        // The Withings service is not set up (or no longer): hide the weight.
        weight = null;
        lastWeightBody = '';
        writeCache(WEIGHT_CACHE_KEY, null);
        return;
      }
      if (!response.ok) return;
      const body = await response.text();
      showWeight(body);
      writeCache(WEIGHT_CACHE_KEY, body);
    } catch {
      // Offline or a broken file: keep showing the last good weight.
    }
  }

  async function load() {
    loading = true;
    try {
      await checkHealth();
      const session = await fetchSession();
      if (session && session.authRequired && !session.authenticated) {
        error = null;
        if (model !== null) markExpired(false);
        return;
      }
      void loadWeight();
      void fetchBackupStatus();
      await refresh();
      error = null;
      void sync();
    } catch (e) {
      if (e instanceof HttpStatusError && e.status === 401) {
        // Background refresh never pops a modal overlay over the current view.
        error = null;
        markExpired(false);
      } else if (e instanceof HttpStatusError && e.status === 404) {
        error = i18n.t.errors.dataNotFound;
      } else if (e instanceof SyntaxError) {
        error = i18n.t.errors.invalidJson;
      } else if (e instanceof DataError) {
        error = e.message;
      } else if (device.storeError) {
        error = device.storeError;
      } else {
        error = i18n.t.errors.noConnection;
      }
    } finally {
      loading = false;
    }
  }

  function handleSignedIn() {
    void sync();
    void load();
  }

  async function handleLoggedOut() {
    await clearLocalData();
    writeCache(CACHE_KEY, null);
    writeCache(WEIGHT_CACHE_KEY, null);
    model = null;
    data = null;
    weight = null;
    lastBody = '';
    lastToday = '';
    lastWeightBody = '';
    lastWeightToday = '';
    error = null;
    if (auth.authRequired) {
      history.replaceState(null, '', location.pathname + location.search);
      page = 'home';
    }
  }

  function start() {
    if (!data || !model?.next) return;
    const current = model;
    const now = new Date();
    const { draft, record: session } = startWorkout(data, model.next.plan, (id) => nameOf(current, id), now);
    // Plans derived from the history would follow this workout's deviations: store them before it starts.
    record([...storeDerivedPlans(data, model.plans, now), session], draft)
      .then(() => {
        startFailed = null;
        open(TRAINING_HASH);
      })
      .catch(() => (startFailed = i18n.t.errors.startFailed));
  }

  function download() {
    const text = exportText(new Date());
    if (!text) return;
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `trainingsdaten-${todayIn(data?.timezone ?? 'Europe/Zurich')}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || page !== 'training') return;
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    goHome();
  }

  onMount(() => {
    const cachedWeight = readCache(WEIGHT_CACHE_KEY);
    if (cachedWeight) {
      try {
        showWeight(cachedWeight);
      } catch {
        // Replaced by the next successful load.
      }
    }
    void init().then(() => {
      // Before the device store existed, the last file lived in localStorage: show it until the first load.
      if (device.view === null) {
        const cached = readCache(CACHE_KEY);
        if (cached) {
          try {
            show(cached);
          } catch {
            // Replaced by the next successful load.
          }
        }
      }
      return load();
    });
    window.addEventListener('hashchange', route);
    window.addEventListener('keydown', onKeydown);
    // Opening the app from the home screen or switching back to the tab fetches fresh data.
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    const unwatch = watch();
    const offSystem = onSystemChange(() => applyTheme(theme));
    const offTheme = onThemeChange((next) => (theme = next));
    return () => {
      unwatch();
      offSystem();
      offTheme();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('hashchange', route);
      window.removeEventListener('keydown', onKeydown);
    };
  });
</script>

<a class="skip" href="#inhalt">{t.skipToContent}</a>

<div class={['app', focusMode && 'bare']}>
  {#if !focusMode}
    <aside class="side" aria-label={t.nav.label}>
      <a class="brand" href={HOME_HASH} onclick={(e) => { if (page === 'home') e.preventDefault(); }}>
        <Logo size={26} />
        <span>{t.appName}</span>
      </a>
      <nav class="side-nav" aria-label={t.nav.sections}>
        {#each navItems as item (item.id)}
          <a href={item.href} aria-current={page === item.id ? 'page' : undefined}>
            <item.icon size={18} strokeWidth={1.75} aria-hidden="true" />
            <span>{item.label}</span>
          </a>
        {/each}
        <a href={MORE_HASH} class="bottom" aria-current={page === 'more' ? 'page' : undefined}>
          <Settings2 size={18} strokeWidth={1.75} aria-hidden="true" />
          <span>{t.nav.settings}</span>
        </a>
      </nav>
      <div class="side-foot">
        <span>v{VERSION}</span>
        <button
          type="button"
          class="theme-btn"
          onclick={cycleTheme}
          aria-label={t.theme.toggleTitle[theme]}
          title={t.theme.toggleTitle[theme]}
        >
          {#if theme === 'light'}
            <Sun size={17} strokeWidth={1.75} aria-hidden="true" />
          {:else if theme === 'dark'}
            <Moon size={17} strokeWidth={1.75} aria-hidden="true" />
          {:else}
            <SunMoon size={17} strokeWidth={1.75} aria-hidden="true" />
          {/if}
        </button>
      </div>
    </aside>
  {/if}

  <main id="inhalt" tabindex="-1" class={['page', loading && model && 'stale']}>
    {#if locked}
      <section class="lock" aria-labelledby="lock-title">
        <span class="brand">
          <Logo size={28} />
          <span>{t.appName}</span>
        </span>
        <h1 id="lock-title" class="lock-title">
          {auth.setupRequired ? t.auth.setupTitle : t.auth.loginTitle}
        </h1>
        <AuthForm
          mode={auth.setupRequired ? 'setup' : 'login'}
          note={auth.setupRequired ? t.auth.setupNote : t.auth.loginNote}
          onsuccess={handleSignedIn}
          idPrefix="lock"
        />
        {#if device.hasLocalData}
          <DataTools onexport={download} />
        {/if}
      </section>
    {:else}
      {#if page !== 'training'}
        <div class={['topbar', page !== 'home' && device.outbox.length === 0 && 'mobile-brand-only']}>
          {#if page === 'home'}
            <span class="brand mobile-only">
              <Logo size={26} />
              <span>{t.appName}</span>
            </span>
          {/if}
          {#if device.outbox.length > 0 && !auth.expired}
            <button type="button" class="unsent" onclick={() => sync()} title={device.sendError ?? t.common.sendNow}>
              {device.syncing ? t.common.sending : t.common.unsent(device.outbox.length)}
            </button>
          {/if}
        </div>
      {/if}

      {#if auth.expired && page !== 'training'}
        <div class="expired-banner" role="status">
          <span>{t.auth.pageExpiredBar(device.outbox.length)}</span>
          <button type="button" class="reload" onclick={() => openPrompt()}>{t.auth.loginBtn}</button>
        </div>
      {/if}

      <DeviceAlerts onexport={download} />
      {#if stale && device.draft && data}
        <StalePrompt draft={device.draft} timeZone={data.timezone} ondismiss={() => (staleDismissed = true)} />
      {/if}

      {#if page === 'more'}
        <MorePage
          version={VERSION}
          updatedAt={model?.updatedAt ?? null}
          timeZone={model?.timeZone ?? null}
          {loading}
          {hasWeight}
          onreload={load}
          onexport={download}
          onsignedIn={handleSignedIn}
          onsignedOut={handleLoggedOut}
        />
      {:else if page === 'weight' && weight}
        <WeightPage {weight} workoutDates={model ? model.workouts.map((w) => w.date) : null} />
      {:else if page === 'training' && device.draft && data && model}
        <TrainingPage draft={device.draft} {data} {model} onclose={goHome} />
      {:else if page === 'plans' && canLog && data && model}
        <PlanEditor {data} {model} />
      {:else if model && data}
        {#if error}
          <p class="banner" role="status">{t.start.staleBanner(error)}</p>
        {/if}
        {#if startFailed}
          <p class="banner" role="alert">{startFailed}</p>
        {/if}

        {#if page === 'map'}
          <MuscleMap {model} />
        {:else}
          {#if page === 'training'}
            <p class="banner" role="status">{t.start.noTrainingRunning}</p>
          {/if}
          <StartPage
            {model}
            {data}
            {weight}
            {canLog}
            action={startAction}
            mapHref={MAP_HASH}
            weightHref={WEIGHT_HASH}
            oneditChange={(open) => (editingWorkout = open)}
          />
        {/if}

        <footer class="footer">
          <p>{t.start.updatedAt(formatTimestamp(model.updatedAt, model.timeZone))}</p>
          <button type="button" class="reload" onclick={load} disabled={loading}>
            {loading ? t.common.loading : t.common.reload}
          </button>
        </footer>
      {:else if error}
        <section class="failure" role="alert">
          <h1 class="failure-title">{t.start.noDataTitle}</h1>
          <p>{error}</p>
          <button type="button" class="reload" onclick={load} disabled={loading}>{t.common.retry}</button>
          {#if hasWeight}
            <a class="nav-link" href={WEIGHT_HASH}>{t.start.viewWeight}</a>
          {/if}
          {#if device.hasLocalData}
            <DataTools onexport={download} />
          {/if}
        </section>
      {/if}
    {/if}
  </main>
</div>

{#if auth.promptOpen}
  <AuthSheet
    canDismiss={model !== null || device.draft !== null || !auth.authRequired}
    onclose={closePrompt}
    onsuccess={handleSignedIn}
  />
{/if}

{#if !focusMode}
  <nav class="tabs" aria-label={t.nav.label}>
    {#each navItems as item (item.id)}
      <a href={item.href} aria-current={page === item.id ? 'page' : undefined}>
        <item.icon size={20} strokeWidth={1.75} aria-hidden="true" />
        <span>{item.mobile}</span>
      </a>
    {/each}
    <a href={MORE_HASH} aria-current={page === 'more' ? 'page' : undefined}>
      <Ellipsis size={20} strokeWidth={1.75} aria-hidden="true" />
      <span>{t.nav.more}</span>
    </a>
  </nav>
{/if}

<style>
  .app {
    min-height: 100dvh;
    padding-bottom: calc(4.75rem + env(safe-area-inset-bottom, 0px));
  }

  .app.bare {
    padding-bottom: 0;
  }

  .side {
    display: none;
  }

  .page {
    width: 100%;
    max-width: calc(var(--page-measure) + 2 * var(--gutter));
    margin: 0 auto;
    padding: max(env(safe-area-inset-top), 1.25rem) var(--gutter) 2.5rem;
    outline: none;
    transition: opacity 0.2s;
  }

  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    margin-bottom: 0.75rem;
  }

  .topbar.mobile-brand-only {
    display: none;
  }

  .brand {
    display: inline-flex;
    align-items: center;
    gap: 0.6rem;
    color: var(--ink);
    font-size: var(--text-l);
    font-weight: 600;
    letter-spacing: -0.03em;
    text-decoration: none;
  }

  .unsent {
    margin-left: auto;
    min-height: var(--control);
    padding: 0 0.85rem;
    border: 1px dashed var(--line-strong);
    border-radius: var(--radius-m);
    background: transparent;
    color: var(--soft);
    font-size: var(--text-s);
    font-weight: 600;
    cursor: pointer;
  }

  .stale {
    opacity: 0.6;
  }

  .banner {
    margin: 1.5rem 0;
    padding: 0.75rem 1rem;
    border-left: 3px solid var(--warn);
    border-radius: 0 var(--radius-s) var(--radius-s) 0;
    background: var(--surface);
    color: var(--soft);
    font-size: var(--text-s);
  }

  .expired-banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    margin: 0.75rem 0 1.25rem;
    padding: 0.75rem 1rem;
    border-left: 3px solid var(--warn);
    border-radius: 0 var(--radius-s) var(--radius-s) 0;
    background: var(--surface);
    color: var(--ink);
    font-size: var(--text-s);
  }

  .lock {
    margin: 8vh auto 0;
    max-width: 24rem;
    display: grid;
    gap: 1.25rem;
  }

  .lock-title {
    font-size: var(--text-h1);
    font-weight: 600;
    letter-spacing: var(--tracking-heading);
    line-height: 1.15;
  }

  .footer {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem 1rem;
    align-items: center;
    justify-content: space-between;
    margin-top: 3rem;
    padding-top: 1rem;
    border-top: 1px solid var(--line);
    color: var(--soft);
    font-size: var(--text-s);
  }

  .reload,
  .nav-link {
    display: inline-flex;
    align-items: center;
    min-height: var(--control);
    padding: 0 1rem;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-m);
    background: transparent;
    color: var(--ink);
    font-size: var(--text-s);
    font-weight: 600;
    text-decoration: none;
    cursor: pointer;
  }

  .reload:hover:not(:disabled),
  .nav-link:hover {
    border-color: var(--ink);
  }

  .failure {
    margin-top: 16vh;
    display: grid;
    gap: 1rem;
    justify-items: start;
    color: var(--soft);
  }

  .failure-title {
    color: var(--ink);
    font-size: var(--text-h1);
    font-weight: 600;
    line-height: 1.1;
  }

  /* Bottom tab bar on phones (< 900 px) */
  .tabs {
    position: fixed;
    inset: auto 0 0;
    z-index: 20;
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    padding: 0 0.25rem max(0.4rem, env(safe-area-inset-bottom, 0px));
    background: var(--bg);
    border-top: 1px solid var(--line);
  }

  .tabs a {
    position: relative;
    display: grid;
    align-content: center;
    justify-items: center;
    gap: 0.2rem;
    min-height: 3.5rem;
    padding: 0.35rem 0.15rem 0.2rem;
    color: var(--soft);
    font-size: var(--text-xs);
    font-weight: 500;
    text-decoration: none;
  }

  .tabs a[aria-current='page'] {
    color: var(--ink);
    font-weight: 600;
  }

  .tabs a[aria-current='page']::before {
    content: '';
    position: absolute;
    top: -1px;
    left: 20%;
    right: 20%;
    height: 3px;
    background: var(--accent);
  }

  /* PC sidebar (>= 900 px): matches batzen / life-hub */
  @media (min-width: 900px) {
    .app {
      display: grid;
      grid-template-columns: 15.5rem minmax(0, 1fr);
      padding-bottom: 0;
    }

    .app.bare {
      grid-template-columns: minmax(0, 1fr);
    }

    .tabs,
    .mobile-only {
      display: none;
    }

    .side {
      position: sticky;
      top: 0;
      height: 100dvh;
      display: flex;
      flex-direction: column;
      padding: 1.5rem 0 1.25rem;
      border-right: 1px solid var(--line);
      overflow-y: auto;
    }

    .side .brand {
      padding: 0 1.5rem 1.5rem;
    }

    .side-nav {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 0.1rem;
    }

    .side-nav a {
      position: relative;
      display: flex;
      align-items: center;
      gap: 0.75rem;
      min-height: 2.6rem;
      padding: 0 1.5rem;
      color: var(--soft);
      font-size: var(--text-s);
      font-weight: 500;
      text-decoration: none;
    }

    .side-nav a:hover {
      color: var(--ink);
    }

    .side-nav a[aria-current='page'] {
      color: var(--ink);
      font-weight: 600;
      box-shadow: inset 3px 0 0 var(--accent);
    }

    .side-nav a.bottom {
      margin-top: auto;
    }

    .side-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.75rem 1.5rem 0;
      color: var(--soft);
      font-size: var(--text-xs);
    }

    .theme-btn {
      display: grid;
      place-items: center;
      width: 2rem;
      height: 2rem;
      border: 0;
      border-radius: var(--radius-s);
      background: transparent;
      color: var(--soft);
      cursor: pointer;
    }

    .theme-btn:hover {
      color: var(--ink);
      background: var(--surface-2);
    }

    .page {
      max-width: 52rem;
      padding: 2rem 3rem 4rem;
    }
  }
</style>
