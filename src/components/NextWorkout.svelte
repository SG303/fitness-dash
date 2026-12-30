<script lang="ts">
  import { formatLongDate, formatValue, localizeSets } from '../lib/format';
  import { i18n } from '../lib/i18n';
  import type { NextWorkout } from '../lib/model';

  let { next }: { next: NextWorkout } = $props();
  const t = $derived(i18n.t);
</script>

<div class="next">
  {#if next.basedOn}
    <p class="section-note">{t.nextWorkout.basedOn(formatLongDate(next.basedOn, i18n.lang))}</p>
  {:else}
    <p class="section-note">{t.nextWorkout.notLoggedYet(next.plan)}</p>
  {/if}

  {#if next.items.length > 0}
    <ol class="items">
      {#each next.items as item, i (item.id)}
        <li class="item">
          <span class="index figure" aria-hidden="true">{i + 1}</span>
          <div class="body">
            <p class="line">
              <span class="name">{item.name}</span>
              {#if item.exercise}
                <span class="value figure">{formatValue(item.exercise.latest.value, item.exercise.unit, i18n.lang)}</span>
              {/if}
            </p>
            {#if item.exercise}
              <p class="sets">{localizeSets(item.exercise.latest.sets, i18n.lang)}</p>
            {/if}
            {#if item.skippedLastTime}
              <p class="sets">{t.nextWorkout.skippedLastTime}</p>
            {/if}
            {#if item.comment}
              <p class="note">{item.comment}</p>
            {/if}
          </div>
        </li>
      {/each}
    </ol>
  {/if}

  {#if next.openComments.length > 0}
    <h3 class="sub">{t.nextWorkout.openCommentsTitle}</h3>
    <ul class="items">
      {#each next.openComments as c (c.id)}
        <li class="item plain">
          <div class="body">
            <p class="name">{c.name}</p>
            <p class="note">{c.text}</p>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .items {
    margin-top: 0.75rem;
  }

  .item {
    display: grid;
    grid-template-columns: 1.75rem 1fr;
    gap: 0.5rem;
    padding: 0.7rem 0;
    border-top: 1px solid var(--line);
  }

  .item:first-child {
    border-top: 0;
  }

  .item.plain {
    grid-template-columns: 1fr;
  }

  .index {
    color: var(--soft);
    font-size: var(--text-l);
    line-height: 1.2;
  }

  .line {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
  }

  .name {
    font-weight: 500;
    line-height: 1.35;
  }

  .value {
    font-size: var(--text-h2);
    line-height: 1;
    white-space: nowrap;
  }

  .sets {
    color: var(--soft);
    font-size: var(--text-s);
  }

  .note {
    margin-top: 0.4rem;
    padding: 0.35rem 0.6rem;
    border-left: 2px solid var(--accent);
    background: var(--surface);
    color: var(--soft);
    font-size: var(--text-s);
    line-height: 1.4;
  }

  .sub {
    margin-top: 1.5rem;
    font-size: var(--text-m);
    font-weight: 600;
  }
</style>
