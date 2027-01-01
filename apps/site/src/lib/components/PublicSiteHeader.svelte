<script lang="ts">
import Heart from '@lucide/svelte/icons/heart';
import Search from '@lucide/svelte/icons/search';
import User from '@lucide/svelte/icons/user';
import type { Snippet } from 'svelte';
import { page } from '$app/state';
import type { Brand } from '$lib/brand';

let {
  signedIn = false,
  showAccount = true,
  actions,
  center,
  auxiliary,
}: {
  signedIn?: boolean;
  showAccount?: boolean;
  actions?: Snippet;
  center?: Snippet;
  auxiliary?: Snippet;
} = $props();

const shell = $derived(
  (
    page.data as
      | { shell?: { appName?: string | null; brand?: Brand | null } }
      | undefined
  )?.shell,
);
// The centre belongs to the page's own actions when it has any.
const brand = $derived(!center && shell?.brand?.logo ? shell.brand : null);
</script>
<header class="site-header" class:branded={brand} class:crowded={brand && actions} class:mark={brand?.favicon}>
  <nav aria-label="Main navigation">
    {#if showAccount}<a href={signedIn ? '/admin' : '/login?next=%2Fshortlist'} aria-label={signedIn ? 'Your workspace' : 'Sign in'} title={signedIn ? 'Your workspace' : 'Sign in'}><User size={22} aria-hidden="true" /></a>{/if}
    <a href={signedIn ? '/admin/tasks' : '/shortlist'} aria-label={signedIn ? 'Tasks' : 'Shortlist'} title={signedIn ? 'Tasks' : 'Shortlist'}><Heart size={22} aria-hidden="true" /></a>
    <a href={signedIn ? '/admin/opportunities' : '/'} aria-label="Search" title={signedIn ? 'Opportunities' : 'Search'}><Search size={22} aria-hidden="true" /></a>
  </nav>
  {#if brand}
    <a class="logo" href="/" aria-label={`${shell?.appName ?? 'Site'}, home`}>
      <img class="wide on-light" class:only={!brand.logoOnDark} src={brand.logo} alt="" />
      {#if brand.logoOnDark}<img class="wide on-dark" src={brand.logoOnDark} alt="" />{/if}
      {#if brand.favicon}<img class="small" src={brand.favicon} alt="" />{/if}
    </a>
  {/if}
  {#if center}<div class="header-center">{@render center()}</div>{/if}
  {#if auxiliary}<div class="header-auxiliary">{@render auxiliary()}</div>{/if}
  {#if actions}<div class="header-actions">{@render actions()}</div>{/if}
</header>
<style>
.site-header { position:relative; display:grid; grid-template-columns:1fr auto 1fr; grid-template-rows:56px; flex-shrink:0; align-items:center; justify-content:space-between; gap:.75rem; width:100%; min-height:55px; padding:.25rem .75rem; box-sizing:border-box; border-bottom:1px solid var(--border-strong); background:var(--bg); color:var(--ink); }
nav { grid-column:1; grid-row:1; display:flex; gap:.25rem; }
a { display:inline-flex; align-items:center; justify-content:center; width:44px; height:44px; border-radius:50%; }
a:hover { background:var(--tag-bg); }
a:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
.header-actions { grid-column:3; grid-row:1; justify-self:end; display:flex; align-items:center; }
.header-center { grid-column:2; grid-row:1; }
.header-auxiliary { position:absolute; left:10rem; top:50%; transform:translateY(-50%); }
@media(max-width:48rem) {
  .site-header { grid-template-rows:44px 56px; row-gap:.4rem; }
  .header-center { grid-column:1 / -1; grid-row:2; justify-self:center; }
  .header-auxiliary { left:.75rem; top:auto; bottom:10px; transform:none; }
}
.logo { grid-column:2; grid-row:1; width:auto; min-width:44px; border-radius:.5rem; }
.logo:hover { background:none; }
.logo img { display:block; width:auto; max-width:40vw; height:30px; object-fit:contain; }
.logo .small { display:none; height:36px; }
.logo .on-dark { display:none; }
:global(:root[data-color-scheme='dark']) .logo .on-dark { display:block; }
:global(:root[data-color-scheme='dark']) .logo .on-light:not(.only) { display:none; }
@media(max-width:48rem) {
  .site-header.branded { grid-template-rows:44px; }
}
@media(max-width:32rem) {
  .site-header.mark .logo .wide { display:none; }
  .site-header.mark .logo .small { display:block; }
  /* A full logo and the page's own buttons do not fit side by side. */
  .site-header.crowded:not(.mark) .logo { display:none; }
}
@media(max-width:22rem) {
  .site-header.crowded .logo { display:none; }
}
/* The workspace header is two rows tall on phones, so the logo gets its own. */
@media(max-width:48rem) {
  :global(.smrt-admin-shell) .site-header.branded { grid-template-rows:44px 56px; }
  :global(.smrt-admin-shell) .site-header.branded .logo { display:inline-flex; grid-column:1 / -1; grid-row:2; justify-self:center; }
  :global(.smrt-admin-shell) .site-header.branded .logo img { max-width:80vw; }
  /* Unless the page's own controls already fill that row. */
  :global(.smrt-admin-shell) .site-header.branded:has(.header-auxiliary, :global(.task-header-controls), :global(.source-header-controls)) .logo { display:none; }
}
@media(max-width:32rem) {
  :global(.smrt-admin-shell) .site-header.branded .logo .small { display:none; }
  :global(.smrt-admin-shell) .site-header.branded .logo .on-light { display:block; }
  :global(:root[data-color-scheme='dark'] .smrt-admin-shell) .site-header.branded .logo .on-light:not(.only) { display:none; }
  :global(:root[data-color-scheme='dark'] .smrt-admin-shell) .site-header.branded .logo .on-dark { display:block; }
}
@media print { .site-header { display:none; } }
</style>
