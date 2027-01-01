<script lang="ts">
/** Drawing for a career category; unknown categories get the plain dot. */
let { id }: { id: string } = $props();
</script>

<svg viewBox="0 0 32 32" aria-hidden="true">
  {#if id === 'business'}
    <rect class="s" x="5" y="11" width="22" height="15" rx="3.5"/><path class="s" d="M12 11V8.5A2.5 2.5 0 0 1 14.5 6h3A2.5 2.5 0 0 1 20 8.5V11"/><circle class="f" cx="16" cy="18.5" r="2"/>
  {:else if id === 'care'}
    <path class="s" d="M16 26.5C8.5 21 5 16.5 5 12.2 5 9 7.5 6.5 10.6 6.5c2.1 0 4 1.1 5.4 3 1.4-1.9 3.3-3 5.4-3C24.5 6.5 27 9 27 12.2c0 4.3-3.5 8.8-11 14.3z"/><circle class="f" cx="16" cy="15" r="2"/>
  {:else if id === 'trades'}
    <path class="s" d="M19 12L7.5 25.5"/><path class="s" stroke-width="5.4" d="M15.5 7.5l9 7.5"/>
  {:else if id === 'manufacturing'}
    <rect class="s" x="9" y="6" width="14" height="12" rx="2.5"/><path class="s" d="M16 6v4M4.5 22.5h23"/><circle class="f" cx="9" cy="27" r="2"/><circle class="f" cx="16" cy="27" r="2"/><circle class="f" cx="23" cy="27" r="2"/>
  {:else if id === 'education'}
    <path class="s" d="M16 10c-3-2-7.5-2.3-11-1.2v15.4c3.5-1.1 8-.8 11 1.3 3-2.1 7.5-2.4 11-1.3V8.8c-3.5-1.1-8-.8-11 1.2zM16 10v15.5"/>
  {:else if id === 'finance'}
    <path class="s" d="M8 25v-7M16 25V8M24 25V13"/><circle class="f" cx="8" cy="12" r="2"/>
  {:else if id === 'service'}
    <path class="s" d="M6.5 22a9.5 9.5 0 0 1 19 0zM4.5 26h23"/><circle class="f" cx="16" cy="8" r="2.2"/>
  {:else if id === 'sales'}
    <path class="s" d="M5.5 17.5L16.5 6.5H26V16L15 27z"/><circle class="f" cx="21" cy="11.5" r="2"/>
  {:else if id === 'people'}
    <circle class="f" cx="11" cy="10" r="3.6"/><path class="s" d="M4.5 25.5c0-5 2.9-8 6.5-8s6.5 3 6.5 8"/><circle class="f" cx="22.5" cy="11.5" r="3"/><path class="s" d="M21.5 18.2c3.4-.5 6 2.3 6 7.3"/>
  {:else if id === 'environment'}
    <path class="s" d="M16 5c-4 6-8 10-8 14.5a8 8 0 0 0 16 0C24 15 20 11 16 5z"/><circle class="f" cx="16" cy="20" r="2"/>
  {:else if id === 'creative'}
    <path class="s" d="M6.5 25.5l1.8-6.3L21 6.5l4.5 4.5-12.7 12.7z"/><circle class="f" cx="6.8" cy="25.2" r="2"/>
  {:else if id === 'technology'}
    <path class="s" d="M11.5 9.5L5 16l6.5 6.5M20.5 9.5L27 16l-6.5 6.5"/><circle class="f" cx="16" cy="16" r="2.2"/>
  {:else}
    <circle class="f" cx="16" cy="16" r="6"/>
  {/if}
</svg>

<style>
  svg { display:block; width:40px; height:40px; }
  .s { fill:none; stroke:currentColor; stroke-width:2.6; stroke-linecap:round; stroke-linejoin:round; }
  .s[stroke-width] { stroke-width:5.4; }
  .f { fill:currentColor; }
</style>
