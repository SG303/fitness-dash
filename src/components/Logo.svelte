<script lang="ts">
  let { size = 28 }: { size?: number } = $props();
</script>

<svg class="logo" width={size} height={size} viewBox="0 0 512 512" aria-hidden="true">
  <rect width="512" height="512" rx="96" fill="var(--surface-2)" />
  <g fill="var(--line-strong)" opacity="0.45">
    <circle cx="148" cy="148" r="40" />
    <circle cx="256" cy="148" r="40" />
    <circle cx="364" cy="256" r="40" />
    <circle cx="148" cy="364" r="40" />
  </g>
  <g fill="var(--accent)">
    <circle cx="364" cy="148" r="40" />
    <circle cx="148" cy="256" r="40" />
    <circle cx="256" cy="256" r="40" />
    <circle cx="256" cy="364" r="40" />
    <circle cx="364" cy="364" r="40" />
  </g>
</svg>

<style>
  .logo {
    display: block;
    flex: none;
  }
</style>
