<script lang="ts">
  import { i18n } from '../lib/i18n';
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
  const t = $derived(i18n.t);

  type Field = 'reps' | 'weight_kg' | 'duration_seconds';
  const fields = $derived<{ key: Field; name: string; unit: string; step: number }[]>(
    measurement === 'duration'
      ? [{ key: 'duration_seconds', name: t.sets.duration, unit: t.units.s, step: 5 }]
      : measurement === 'reps'
        ? [{ key: 'reps', name: t.sets.reps, unit: '×', step: 1 }]
        : [
            { key: 'reps', name: t.sets.reps, unit: '×', step: 1 },
            { key: 'weight_kg', name: t.sets.weight, unit: t.units.kg, step: 1 },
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
</script>

<div class="editor" role="group" aria-label={t.sets.groupAria(label)}>
  <div class="row">
    <span class="what">{t.sets.setsLabel}</span>
    <div class="stepper">
      <button type="button" onclick={() => count(-1)} disabled={sets.length <= 1} aria-label={t.sets.fewerSets}>−</button>
      <output class="figure">{sets.length}</output>
      <button type="button" onclick={() => count(1)} disabled={sets.length >= MAX_SETS} aria-label={t.sets.moreSets}>+</button>
    </div>
  </div>
  {#if !single}
    {#each fields as f (f.key)}
      <div class="row">
        <label class="what" for="all-{label}-{f.key}">{f.name}</label>
        <div class="stepper">
          <button type="button" onclick={() => step(f.key, -f.step)} aria-label={t.sets.less(f.name)}>−</button>
          <input
            id="all-{label}-{f.key}"
            class="figure"
            inputmode={f.key === 'weight_kg' ? 'decimal' : 'numeric'}
            placeholder={common(f.key) === null && sets.some((s) => s[f.key] !== null) ? t.sets.mixedPlaceholder : ''}
            value={common(f.key) ?? ''}
            oninput={(e) => setAll(f.key, parse(e.currentTarget.value, f.key))}
          />
          <span class="unit">{f.unit}</span>
          <button type="button" onclick={() => step(f.key, f.step)} aria-label={t.sets.more(f.name)}>+</button>
        </div>
      </div>
    {/each}
  {:else}
    <ol class="single">
      {#each sets as s, i (i)}
        <li>
          <span class="what">{t.sets.setNumber(s.set_number, s.side)}</span>
          {#each fields as f (f.key)}
            <label class="cell">
              <span class="visually-hidden">{t.sets.fieldForSet(f.name, s.set_number)}</span>
              <input
                class="figure"
                inputmode={f.key === 'weight_kg' ? 'decimal' : 'numeric'}
                value={s[f.key] ?? ''}
                oninput={(e) => setOne(i, f.key, parse(e.currentTarget.value, f.key))}
              />
              <span class="unit">{f.unit}</span>
            </label>
          {/each}
        </li>
      {/each}
    </ol>
  {/if}
  <button type="button" class="mode" onclick={() => (single = !single)}>
    {single ? t.sets.editAll : t.sets.editSingle}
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
    color: var(--soft);
    font-size: var(--text-s);
  }

  .stepper {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  .stepper button {
    width: var(--control);
    height: var(--control);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-m);
    background: var(--surface);
    font-size: var(--text-l);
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
    min-height: var(--control);
    border: 1px solid transparent;
    border-radius: var(--radius-s);
    background: transparent;
    color: var(--ink);
    font-family: inherit;
    font-size: var(--text-h2);
    text-align: center;
  }

  output {
    display: grid;
    place-items: center;
    width: 3rem;
  }

  input {
    border-color: var(--line-strong);
    background: var(--bg);
  }

  input::placeholder {
    font-size: var(--text-s);
    font-weight: 500;
  }

  .unit {
    min-width: 1.5rem;
    color: var(--soft);
    font-size: var(--text-s);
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
    font-size: var(--text-l);
  }

  .mode {
    justify-self: start;
    padding: 0.4rem 0;
    border: 0;
    background: none;
    color: var(--soft);
    font-size: var(--text-s);
    text-decoration: underline;
    text-decoration-color: var(--soft);
    text-underline-offset: 4px;
    cursor: pointer;
  }
</style>
