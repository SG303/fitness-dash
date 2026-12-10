<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { todayIn } from './lib/dates';
  import { HttpStatusError, checkHealth, device, exportText, init, record, refresh, sync, watch } from './lib/device.svelte';
  import { formatTimestamp, plural } from './lib/format';
  import { DataError, buildModel, buildWeight, nameOf, parseData, parseWeightData, type Model, type WeightModel } from './lib/model';
  import { isStale, planRecord, startWorkout } from './lib/training';
  import type { RawData } from './lib/types';
  import Activity from './components/Activity.svelte';
  import Stats from './components/Stats.svelte';
  import NextWorkout from './components/NextWorkout.svelte';
  import WeeklyVolume from './components/WeeklyVolume.svelte';
  import ExerciseList from './components/ExerciseList.svelte';
  import ThemeSwitch from './components/ThemeSwitch.svelte';
  import MuscleMap from './components/MuscleMap.svelte';
  import MuscleTeaser from './components/MuscleTeaser.svelte';
  import WeightPage from './components/WeightPage.svelte';
  import WeightTeaser from './components/WeightTeaser.svelte';
  import TrainingPage from './components/TrainingPage.svelte';
  import PlanEditor from './components/PlanEditor.svelte';
  import DeviceAlerts from './components/DeviceAlerts.svelte';
  import DataTools from './components/DataTools.svelte';
  import StalePrompt from './components/StalePrompt.svelte';

  const TIMEOUT_MS = 8000;
  /** Legacy cache of the training file from before the device store; read once as a fallback. */
  const CACHE_KEY = 'fitness-dash:data';
  /** Weight from the optional Withings service; 404 when it is not set up. */
  const WEIGHT_URL = '/data/gewichtsdaten.json';
  const WEIGHT_CACHE_KEY = 'fitness-dash:weight';
  /** Pages of their own at these hashes, so back gestures, bookmarks and reloads work. */
  const MAP_HASH = '#muskelkarte';
  const WEIGHT_HASH = '#gewicht';
  const TRAINING_HASH = '#training';
  const PLANS_HASH = '#plaene';
  type Page = 'home' | 'map' | 'weight' | 'training' | 'plans';
  const HASHES: Record<string, Page> = { [MAP_HASH]: 'map', [WEIGHT_HASH]: 'weight', [TRAINING_HASH]: 'training', [PLANS_HASH]: 'plans' };
  const pageFor = (hash: string): Page => HASHES[hash] ?? 'home';
  const TITLES: Record<Page, string> = {
    home: 'Fitness-Dash',
    map: 'Muskelkarte – Fitness-Dash',
    weight: 'Gewicht – Fitness-Dash',
    training: 'Training – Fitness-Dash',
    plans: 'Pläne – Fitness-Dash',
  };
  const FOCUS: Record<Page, string> = {
    home: '.nav',
    map: '#map-title',
    weight: '#weight-title',
    training: '#training-title',
    plans: '#plans-title',
  };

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

  let page = $state<Page>(pageFor(location.hash));
  /** Opened from the start page in this session: "Zurück" can then go back in the history. */
  let openedFromHome = false;
  let homeScroll = 0;

  async function route() {
    const next = pageFor(location.hash);
    if (next === page) return;
    if (page === 'home') {
      homeScroll = window.scrollY;
      openedFromHome = true;
    }
    page = next;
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
      route();
    }
  }

  function back(event: MouseEvent) {
    event.preventDefault();
    goHome();
  }

  function open(hash: string) {
    location.hash = hash;
  }

  const hasWeight = $derived((weight?.days.length ?? 0) > 0);
  const canLog = $derived(device.logging && !device.storeError && data !== null);
  const stale = $derived(device.draft !== null && !staleDismissed && isStale(device.draft, new Date()));

  $effect(() => {
    document.title = TITLES[page];
  });

  // The view follows the device store: confirmed file plus unsent records.
  $effect(() => {
    const view = device.view;
    if (view === null) return;
    try {
      show(view);
    } catch (e) {
      error = e instanceof DataError ? e.message : 'trainingsdaten.json ist kein gültiges JSON.';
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
      const response = await fetch(WEIGHT_URL, { cache: 'no-cache', signal: AbortSignal.timeout(TIMEOUT_MS) });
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
    void loadWeight();
    try {
      await checkHealth();
      await refresh();
      error = null;
      void sync();
    } catch (e) {
      if (e instanceof HttpStatusError && e.status === 404) {
        error = 'trainingsdaten.json wurde nicht gefunden (HTTP 404). Prüfe DATA_DIR in der .env-Datei.';
      } else if (e instanceof SyntaxError) {
        error = 'trainingsdaten.json ist kein gültiges JSON. Lade in ein paar Sekunden neu.';
      } else if (e instanceof DataError) {
        error = e.message;
      } else if (device.storeError) {
        error = device.storeError;
      } else {
        error = 'Keine Verbindung zum Server. Prüfe Internet und Tailscale.';
      }
    } finally {
      loading = false;
    }
  }

  function start() {
    if (!data || !model?.next) return;
    const current = model;
    const now = new Date();
    const { draft, record: session } = startWorkout(data, model.next.plan, (id) => nameOf(current, id), now);
    // Plans derived from the history would follow this workout's deviations: store them before it starts.
    const plans = data.plans ? [] : Object.entries(model.plans).map(([key, p]) => planRecord(key, p.exercises, p.removed, undefined, now));
    record([...plans, session], draft)
      .then(() => {
        startFailed = null;
        open(TRAINING_HASH);
      })
      .catch(() => (startFailed = 'Training nicht gestartet: Der Gerätespeicher hat den Schritt abgelehnt.'));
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
    // Opening the app from the home screen or switching back to the tab fetches fresh data.
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    const unwatch = watch();
    return () => {
      unwatch();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('hashchange', route);
    };
  });
</script>

<div class="page" class:stale={loading && model}>
  <div class="topbar">
    {#if page !== 'home'}
      <a class="nav" href="./" onclick={back}>
        <svg class="chevron" viewBox="0 0 8 12" aria-hidden="true"><path d="M6 1L1 6l5 5" /></svg>
        Zurück
      </a>
    {:else}
      <span class="links">
        <a class="nav" href={MAP_HASH}>Muskelkarte</a>
        {#if canLog}<a class="nav" href={PLANS_HASH}>Pläne</a>{/if}
      </span>
    {/if}
    {#if device.outbox.length > 0}
      <button type="button" class="unsent" onclick={() => sync()} title={device.sendError ?? 'Jetzt senden'}>
        {device.syncing ? 'Sendet …' : `${plural(device.outbox.length, 'Eintrag', 'Einträge')} nicht gesendet`}
      </button>
    {/if}
  </div>

  <DeviceAlerts onexport={download} />
  {#if stale && device.draft && data}
    <StalePrompt draft={device.draft} timeZone={data.timezone} ondismiss={() => (staleDismissed = true)} />
  {/if}

  {#if page === 'weight' && weight}
    <WeightPage {weight} workoutDates={model ? model.workouts.map((w) => w.date) : null} />
  {:else if page === 'training' && device.draft && data && model}
    <TrainingPage draft={device.draft} {data} {model} onclose={goHome} />
  {:else if page === 'plans' && canLog && data && model}
    <PlanEditor {data} {model} />
  {:else if model && data}
    {#if error}
      <p class="banner" role="status">{error} Angezeigt wird der zuletzt geladene Stand.</p>
    {/if}
    {#if startFailed}
      <p class="banner" role="alert">{startFailed}</p>
    {/if}

    {#if page === 'map'}
      <MuscleMap {model} />
    {:else}
      {#if page === 'training'}
        <p class="banner" role="status">Gerade läuft kein Training. Starte eines beim nächsten Training unten.</p>
      {/if}
      {@const action = device.draft
        ? { label: `Training ${device.draft.session.plan} fortsetzen`, onclick: () => open(TRAINING_HASH) }
        : canLog
          ? { label: 'Training starten', onclick: start }
          : null}
      <Activity {model} {data} canEdit={canLog}>
        {#if model.workouts.length > 0}
          <Stats {model} />
          <MuscleTeaser {model} href={MAP_HASH} />
          {#if hasWeight && weight}
            <WeightTeaser {weight} href={WEIGHT_HASH} />
          {/if}
        {/if}
        {#if model.next && (model.workouts.length > 0 || action)}
          <NextWorkout next={model.next} {action} />
        {/if}
      </Activity>

      {#if model.workouts.length > 0}
        <WeeklyVolume weeks={model.weeks} />
        <ExerciseList exercises={model.exercises} />
      {:else}
        <p class="empty">Sobald das erste Training erfasst ist, erscheinen hier Kennzahlen, Gewichte und Verlauf.</p>
        {#if hasWeight && weight}
          <WeightTeaser {weight} href={WEIGHT_HASH} />
        {/if}
      {/if}
    {/if}

    <footer class="footer">
      <p>Datenstand {formatTimestamp(model.updatedAt, model.timeZone)}</p>
      <button type="button" class="reload" onclick={load} disabled={loading}>
        {loading ? 'Lädt …' : 'Neu laden'}
      </button>
      {#if page === 'home'}
        <div class="settings">
          <ThemeSwitch />
          {#if device.logging || device.hasLocalData}
            <DataTools onexport={download} />
          {/if}
        </div>
      {/if}
    </footer>
  {:else if error}
    <section class="failure" role="alert">
      <h1 class="failure-title">Keine Trainingsdaten</h1>
      <p>{error}</p>
      <button type="button" class="reload" onclick={load} disabled={loading}>Erneut versuchen</button>
      {#if hasWeight}
        <a class="nav" href={WEIGHT_HASH}>Gewicht ansehen</a>
      {/if}
      {#if device.hasLocalData}
        <DataTools onexport={download} />
      {/if}
    </section>
  {/if}
</div>

<style>
  .page {
    max-width: calc(var(--measure) + 2 * var(--gutter));
    margin: 0 auto;
    padding: max(env(safe-area-inset-top), 1.25rem) var(--gutter) max(env(safe-area-inset-bottom), 2rem);
    transition: opacity 0.2s;
  }

  .topbar {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 1rem;
  }

  .nav {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    min-height: calc(2rem + 6px);
    padding: 0 0.9rem;
    border: 1px solid var(--rule);
    border-radius: 999px;
    color: var(--ink);
    font-size: var(--step--1);
    font-weight: 600;
    text-decoration: none;
  }

  .links {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .unsent {
    min-height: calc(2rem + 6px);
    padding: 0 0.9rem;
    border: 1px dashed var(--ink-3);
    border-radius: 999px;
    background: transparent;
    color: var(--ink-2);
    font-size: var(--step--1);
    font-weight: 600;
    cursor: pointer;
  }

  .settings {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem;
    flex-basis: 100%;
  }

  .nav:hover {
    border-color: var(--ink-3);
  }

  .chevron {
    width: 0.5rem;
    height: 0.75rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.5;
  }

  .stale {
    opacity: 0.6;
  }

  .banner,
  .empty {
    margin: 2rem 0;
    padding: 0.75rem 1rem;
    border-left: 3px solid var(--warn);
    background: var(--raised);
    color: var(--ink-2);
    font-size: var(--step--1);
  }

  .empty {
    border-left-color: var(--green);
  }

  .footer {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem 1rem;
    align-items: center;
    justify-content: space-between;
    margin-top: 3.5rem;
    padding-top: 1rem;
    border-top: 1px solid var(--rule);
    color: var(--ink-3);
    font-size: var(--step--1);
  }

  .reload {
    min-height: 2.5rem;
    padding: 0 1rem;
    border: 1px solid var(--rule);
    border-radius: 999px;
    background: transparent;
    font-size: var(--step--1);
    font-weight: 600;
    cursor: pointer;
  }

  .reload:hover:not(:disabled) {
    border-color: var(--ink-3);
  }

  .failure {
    margin-top: 20vh;
    display: grid;
    gap: 1rem;
    justify-items: start;
    color: var(--ink-2);
  }

  .failure-title {
    color: var(--ink);
    font-size: var(--step-3);
    font-stretch: 125%;
    font-weight: 800;
    line-height: 1.05;
  }
</style>
