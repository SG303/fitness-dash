<script lang="ts">
  import { tick } from 'svelte';
  import { FIGURES, KEYBOARD_ORDER, type View } from '../lib/body-art';
  import { daysBetween } from '../lib/dates';
  import { formatDayMonth, formatLongDate, formatNumber } from '../lib/format';
  import { i18n } from '../lib/i18n';
  import { LOAD_STEPS, MUSCLE_PERIODS, SECONDARY_WEIGHT, buildMuscleMap, type Model, type MuscleId } from '../lib/model';
  import BodyFigure from './BodyFigure.svelte';

  let { model }: { model: Model } = $props();

  let weeks = $state(MUSCLE_PERIODS[0]);
  /** Chosen muscle; until the first choice the least trained one is shown. */
  let picked = $state<MuscleId | null>(null);
  let ring = $state(false);
  let stage: HTMLElement;
  let figures: HTMLElement;

  const t = $derived(i18n.t);
  const map = $derived(buildMuscleMap(model, weeks));
  const loads = $derived(new Map(map.muscles.map((m) => [m.id, m])));
  const selected = $derived(loads.get(picked ?? map.muscles[0].id)!);
  const selectedInfo = $derived(t.muscles.names[selected.id]);
  const max = $derived(Math.max(...map.muscles.map((m) => m.perWeek), 1));

  const VIEWS: View[] = ['front', 'back'];
  const keyboard = (view: View) => new Set(KEYBOARD_ORDER.filter((k) => k.view === view).map((k) => k.muscle));
  const KEYBOARD = { front: keyboard('front'), back: keyboard('back') };
  const STEP_KEYS = Array.from({ length: LOAD_STEPS.length + 1 }, (_, i) => i + 1);

  const sets = (n: number) => t.common.sets(formatNumber(n, i18n.lang), n);

  function stepLabel(step: number): string {
    const low = [0, ...LOAD_STEPS][step - 1];
    const high = LOAD_STEPS[step - 1];
    if (step === 1) return t.muscles.under(high);
    return high === undefined ? `${low}+` : `${low}–${high}`;
  }

  function ago(date: string): string {
    const days = daysBetween(date, model.today);
    if (days === 0) return t.muscles.agoToday;
    if (days === 1) return t.muscles.agoYesterday;
    return t.muscles.agoDays(days);
  }

  function choose(id: MuscleId) {
    picked = id;
  }

  /** Choosing in the list brings the figure and the details into view when they are off-screen. */
  function chooseFromList(id: MuscleId) {
    choose(id);
    const box = figures.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      stage.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    }
  }

  function clickFigure(event: MouseEvent) {
    const target = (event.target as Element).closest<SVGElement>('[data-muscle]');
    if (target) choose(target.dataset.muscle as MuscleId);
  }

  // One tab stop for both figures; arrow keys walk the muscles and select them, like radio buttons.
  async function walk(event: KeyboardEvent) {
    const last = KEYBOARD_ORDER.length - 1;
    const current = KEYBOARD_ORDER.findIndex((k) => k.muscle === selected.id);
    const next: Record<string, number> = {
      ArrowRight: current === last ? 0 : current + 1,
      ArrowDown: current === last ? 0 : current + 1,
      ArrowLeft: current === 0 ? last : current - 1,
      ArrowUp: current === 0 ? last : current - 1,
      Home: 0,
      End: last,
    };
    if (!(event.key in next)) return;
    event.preventDefault();
    choose(KEYBOARD_ORDER[next[event.key]].muscle);
    await tick();
    figures.querySelector<SVGElement>(`[data-key="${selected.id}"]`)?.focus();
  }
</script>

<section class="muscles" aria-labelledby="map-title">
  <h1 id="map-title" class="headline" tabindex="-1">{t.muscles.title}</h1>
  <p class="subline">{t.muscles.subline(formatDayMonth(map.start, i18n.lang), formatDayMonth(map.end, i18n.lang))}</p>

  {#if map.unmapped.length > 0}
    <p class="unmapped">
      {t.muscles.unmapped(map.unmapped.map((e) => e.name).join(', '))}
    </p>
  {/if}

  <div class="period" role="group" aria-label={t.muscles.periodLabel}>
    {#each MUSCLE_PERIODS as w (w)}
      <button type="button" aria-pressed={weeks === w} onclick={() => (weeks = w)}>{t.muscles.weeksLabel(w)}</button>
    {/each}
  </div>

  <div class="stage" bind:this={stage}>
    <div class="map">
      <!-- svelte-ignore a11y_interactive_supports_focus -->
      <div
        class="figures"
        role="radiogroup"
        aria-label={t.muscles.figuresAria}
        bind:this={figures}
        onclick={clickFigure}
        onkeydown={walk}
        onfocusin={(event) => (ring = (event.target as Element).matches(':focus-visible'))}
        onfocusout={() => (ring = false)}
      >
        {#each VIEWS as view (view)}
          <BodyFigure {view} figure={FIGURES[view]} {loads} selected={selected.id} keyboard={KEYBOARD[view]} {ring} />
        {/each}
      </div>

      <div class="legend">
        <span class="key"><span class="swatch none" aria-hidden="true"></span>{t.muscles.noneLegend}</span>
        <span class="ramp">
          {#each STEP_KEYS as step (step)}
            <span class="ramp-step">
              <span class="swatch" style:background="var(--load-{step})" aria-hidden="true"></span>
              {stepLabel(step)}
            </span>
          {/each}
        </span>
        <span>{t.muscles.setsPerWeek}</span>
      </div>
    </div>

    <div class="detail" aria-live="polite">
      <h2 class="name">{selectedInfo.name}</h2>
      {#if selectedInfo.aka}
        <p class="aka">{selectedInfo.aka}</p>
      {/if}
      <p class="big">
        <strong class="figure">{formatNumber(selected.perWeek, i18n.lang)}</strong>
        <span>{t.muscles.setsPerWeek}</span>
      </p>
      {#if selected.step === 0}
        <p class="flag"><span class="swatch none" aria-hidden="true"></span>{t.muscles.notTrainedIn(weeks)}</p>
      {:else}
        <p class="fact">{t.muscles.setsWeighted(sets(selected.sets), weeks, formatNumber(SECONDARY_WEIGHT, i18n.lang))}</p>
      {/if}
      <p class="fact">
        {selected.last ? t.muscles.lastTrained(formatLongDate(selected.last, i18n.lang), ago(selected.last)) : t.muscles.neverTrained}
      </p>

      {#if selected.exercises.length > 0}
        <ul class="exercises" aria-label={t.muscles.exercisesInPeriod}>
          {#each selected.exercises as e (e.id)}
            <li>
              <span class="ex-name">{e.name}</span>
              <span class="role">{e.main ? t.muscles.mainMuscle : t.muscles.secondaryMuscle}</span>
              <span class="ex-sets">
                {sets(e.sets)}
                {#if !e.main}<small>{t.muscles.countsAs(formatNumber(e.sets * SECONDARY_WEIGHT, i18n.lang))}</small>{/if}
              </span>
            </li>
          {/each}
        </ul>
      {:else if selected.others.length > 0}
        <p class="fact other">{t.muscles.trainedByOther(selected.others.join(', '))}</p>
      {:else}
        <p class="fact other">{t.muscles.noExerciseTrains}</p>
      {/if}
    </div>
  </div>

  <section class="all" aria-labelledby="all-title">
    <h2 id="all-title" class="section-title">{t.muscles.allTitle}</h2>
    <p class="section-note">{t.muscles.allNote}</p>
    <table class="data-table">
      <thead>
        <tr>
          <th scope="col">{t.muscles.colMuscle}</th>
          <th scope="col" class="bar-cell"><span class="visually-hidden">{t.muscles.colShare}</span></th>
          <th scope="col" class="num">{t.muscles.colSetsPerWeek}</th>
        </tr>
      </thead>
      <tbody>
        {#each map.muscles as m (m.id)}
          <tr class={m.id === selected.id ? 'on' : ''}>
            <td>
              <button type="button" class="row-button" aria-pressed={m.id === selected.id} onclick={() => chooseFromList(m.id)}>
                <span class={['swatch', m.step === 0 && 'none']} style:background={m.step ? `var(--load-${m.step})` : undefined} aria-hidden="true"></span>
                {t.muscles.names[m.id].name}
              </button>
            </td>
            <td class="bar-cell" aria-hidden="true">
              {#if m.perWeek > 0}<span class="bar" style:width="{(m.perWeek / max) * 100}%"></span>{/if}
            </td>
            <td class="num">
              {#if m.step === 0}0<span class="zero">{t.muscles.notTrainedShort}</span>{:else}{formatNumber(m.perWeek, i18n.lang)}{/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </section>
</section>

<style>
  .unmapped {
    margin-top: 1.25rem;
    padding: 0.75rem 1rem;
    border-left: 3px solid var(--warn);
    background: var(--surface);
    color: var(--soft);
    font-size: var(--text-s);
  }

  .stage {
    display: grid;
    gap: 2rem;
    margin-top: 1.75rem;
    scroll-margin-top: 1rem;
  }

  @media (min-width: 40rem) {
    .stage {
      grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
      align-items: start;
    }
  }

  .figures {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.5rem;
  }

  .legend {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 1rem;
    margin-top: 1.25rem;
    color: var(--soft);
    font-size: var(--text-s);
  }

  .key,
  .ramp-step {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
  }

  .ramp {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 0.25rem 0.75rem;
    font-variant-numeric: tabular-nums;
  }

  .swatch {
    flex: none;
    display: inline-block;
    width: 0.875rem;
    height: 0.875rem;
    border-radius: 3px;
  }

  .swatch.none {
    background: repeating-linear-gradient(135deg, var(--warn) 0 2px, var(--none-fill) 2px 5px);
    box-shadow: inset 0 0 0 1px var(--warn);
  }

  .detail {
    padding-top: 1rem;
    border-top: 1px solid var(--line);
  }

  .name {
    font-size: var(--text-l);
    font-weight: 600;
    line-height: 1.2;
  }

  .aka {
    color: var(--soft);
    font-size: var(--text-s);
  }

  .big {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    margin-top: 0.75rem;
    color: var(--soft);
    font-size: var(--text-s);
  }

  .big strong {
    color: var(--ink);
    font-size: clamp(2.25rem, 10vw, 3rem);
    line-height: 1;
  }

  .flag {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    margin-top: 0.6rem;
    padding: 0.2rem 0.6rem 0.2rem 0.4rem;
    border-radius: var(--radius-s);
    background: var(--none-fill);
    color: var(--ink);
    font-size: var(--text-s);
    font-weight: 500;
  }

  .fact {
    margin-top: 0.4rem;
    color: var(--soft);
    font-size: var(--text-s);
  }

  .other {
    margin-top: 1rem;
  }

  .exercises {
    margin-top: 1rem;
    border-top: 1px solid var(--line);
    font-size: var(--text-s);
  }

  .exercises li {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 0 0.75rem;
    padding: 0.5rem 0;
    border-bottom: 1px solid var(--line);
  }

  .ex-name {
    font-weight: 500;
  }

  .role {
    color: var(--soft);
  }

  .ex-sets {
    grid-row: 1 / span 2;
    grid-column: 2;
    align-self: center;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  .ex-sets small {
    display: block;
    color: var(--soft);
    font-size: inherit;
  }

  .all {
    margin-top: 3rem;
  }

  .data-table {
    margin-top: 1rem;
  }

  .data-table td {
    padding: 0;
  }

  .data-table th {
    font-size: var(--text-s);
  }

  .data-table .num {
    padding-right: 0.5rem;
    white-space: nowrap;
  }

  tr.on td {
    background: var(--surface);
  }

  .row-button {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    width: 100%;
    min-height: var(--control);
    padding: 0.25rem 0.5rem;
    border: 0;
    background: none;
    font-weight: 500;
    line-height: 1.25;
    text-align: left;
    cursor: pointer;
  }

  tr.on .row-button {
    box-shadow: inset 3px 0 0 var(--accent);
    font-weight: 600;
  }

  .bar-cell {
    width: 30%;
    padding-inline: 0.5rem;
  }

  .bar {
    display: block;
    height: 6px;
    border-radius: 0 3px 3px 0;
    background: var(--bar);
  }

  .zero {
    display: block;
    color: var(--warn);
    font-size: var(--text-xs);
    font-weight: 600;
    white-space: nowrap;
  }

  @media (max-width: 26rem) {
    .bar-cell {
      width: 16%;
    }
  }
</style>
