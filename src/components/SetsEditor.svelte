<script lang="ts">
  import { MAX_SETS } from '../lib/records';
  import type { DraftSet } from '../lib/training';
  import type { Measurement } from '../lib/types';

  /** Edits the sets of one exercise: all sets at once, or each set on its own. */
  let {
    sets,
    measurement,
    onchange,
    label,
  }: { sets: DraftSet[]; measurement: Measurement; onchange: (sets: DraftSet[]) => void; label: string } = $props();

  let single = $state(false);

  type Field = 'reps' | 'weight_kg' | 'duration_seconds';
  const fields = $derived<{ key: Field; name: string; unit: string; step: number }[]>(
    measurement === 'duration'
      ? [{ key: 'duration_seconds', name: 'Dauer', unit: 's', step: 5 }]
      : measurement === 'reps'
        ? [{ key: 'reps', name: 'Wiederholungen', unit: '×', step: 1 }]
        : [
            { key: 'reps', name: 'Wiederholungen', unit: '×', step: 1 },
            { key: 'weight_kg', name: 'Gewicht', unit: 'kg', step: 1 },
          ],
  );

  /** The shared value of all sets, or null when they differ. */
  function common(key: Field): number | null {
    const values = sets.map((s) => s[key]);
    return values.every((v) => v === values[0]) ? values[0] : null;
  }

  function parse(value: string, key: Field): number | null {
    if (value.trim() === '') return null;
    const n = Number(value.replace(',', '.'));
    if (!Number.isFinite(n) || n < 0) return null;
    return key === 'weight_kg' ? Math.round(n * 100) / 100 : Math.round(n);
  }

  function setAll(key: Field, value: number | null) {
    onchange(sets.map((s) => ({ ...s, [key]: value })));
  }

  function setOne(index: number, key: Field, value: number | null) {
    onchange(sets.map((s, i) => (i === index ? { ...s, [key]: value } : s)));
  }

  function step(key: Field, by: number) {
    const value = common(key) ?? Math.max(0, ...sets.map((s) => s[key] ?? 0));
    setAll(key, Math.max(0, Math.round((value + by) * 100) / 100));
  }

  function count(by: number) {
    if (by > 0 && sets.length < MAX_SETS) {
      const last = sets[sets.length - 1];
      // A side-by-side exercise gets a set per side.
      const add = last?.side && sets.length >= 2 ? sets.slice(-2) : [last ?? { set_number: 1, reps: null, weight_kg: null, duration_seconds: null }];
      onchange([...sets, ...add].slice(0, MAX_SETS).map((s, i) => ({ ...s, set_number: i + 1 })));
    } else if (by < 0 && sets.length > 1) {
      const drop = sets[sets.length - 1].side && sets.length > 2 ? 2 : 1;
      onchange(sets.slice(0, -drop));
    }
  }

  const sideName = (side?: string) => (side === 'left' ? 'links' : side === 'right' ? 'rechts' : '');
</script>

<div class="editor" role="group" aria-label="Sätze {label}">
  <div class="row">
    <span class="what">Sätze</span>
    <div class="stepper">
      <button type="button" onclick={() => count(-1)} disabled={sets.length <= 1} aria-label="Ein Satz weniger">−</button>
      <output class="figure">{sets.length}</output>
      <button type="button" onclick={() => count(1)} disabled={sets.length >= MAX_SETS} aria-label="Ein Satz mehr">+</button>
    </div>
  </div>
  {#if !single}
    {#each fields as f (f.key)}
      <div class="row">
        <label class="what" for="all-{label}-{f.key}">{f.name}</label>
        <div class="stepper">
          <button type="button" onclick={() => step(f.key, -f.step)} aria-label="{f.name} weniger">−</button>
          <input
            id="all-{label}-{f.key}"
            class="figure"
            inputmode={f.key === 'weight_kg' ? 'decimal' : 'numeric'}
            placeholder={common(f.key) === null && sets.some((s) => s[f.key] !== null) ? 'versch.' : ''}
            value={common(f.key) ?? ''}
            onchange={(e) => setAll(f.key, parse(e.currentTarget.value, f.key))}
          />
          <span class="unit">{f.unit}</span>
          <button type="button" onclick={() => step(f.key, f.step)} aria-label="{f.name} mehr">+</button>
        </div>
      </div>
    {/each}
  {:else}
    <ol class="single">
      {#each sets as s, i (i)}
        <li>
          <span class="what">Satz {s.set_number}{s.side ? ` ${sideName(s.side)}` : ''}</span>
          {#each fields as f (f.key)}
            <label class="cell">
              <span class="visually-hidden">{f.name} Satz {s.set_number}</span>
              <input
                class="figure"
                inputmode={f.key === 'weight_kg' ? 'decimal' : 'numeric'}
                value={s[f.key] ?? ''}
                onchange={(e) => setOne(i, f.key, parse(e.currentTarget.value, f.key))}
              />
              <span class="unit">{f.unit}</span>
            </label>
          {/each}
        </li>
      {/each}
    </ol>
  {/if}
  <button type="button" class="mode" onclick={() => (single = !single)}>
    {single ? 'Alle Sätze gleich anpassen' : 'Sätze einzeln anpassen'}
  </button>
</div>

<style>
  .editor {
    display: grid;
    gap: 0.5rem;
    margin-top: 0.75rem;
  }

  .row,
  .single li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
  }

  .what {
    color: var(--ink-2);
    font-size: var(--step--1);
  }

  .stepper {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  .stepper button {
    width: 2.75rem;
    height: 2.75rem;
    border: 1px solid var(--rule);
    border-radius: 999px;
    background: var(--raised);
    font-size: var(--step-1);
    line-height: 1;
    cursor: pointer;
  }

  .stepper button:disabled {
    opacity: 0.4;
    cursor: default;
  }

  output,
  input {
    width: 4.25rem;
    min-height: 2.75rem;
    border: 1px solid transparent;
    border-radius: 8px;
    background: transparent;
    color: var(--ink);
    font-family: inherit;
    font-size: var(--step-2);
    text-align: center;
  }

  output {
    display: grid;
    place-items: center;
    width: 3rem;
  }

  input {
    border-color: var(--rule);
    background: var(--bg);
  }

  input::placeholder {
    font-size: var(--step--1);
    font-weight: 500;
  }

  .unit {
    min-width: 1.5rem;
    color: var(--ink-3);
    font-size: var(--step--1);
  }

  .single {
    display: grid;
    gap: 0.4rem;
  }

  .cell {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  .cell input {
    width: 4rem;
    font-size: var(--step-1);
  }

  .mode {
    justify-self: start;
    padding: 0.4rem 0;
    border: 0;
    background: none;
    color: var(--ink-2);
    font-size: var(--step--1);
    text-decoration: underline;
    text-decoration-color: var(--rule);
    text-underline-offset: 3px;
    cursor: pointer;
  }
</style>
