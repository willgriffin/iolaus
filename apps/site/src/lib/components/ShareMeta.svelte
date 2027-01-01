<script lang="ts">
import { page } from '$app/state';
import type { Brand } from '$lib/brand';

let { title, description }: { title: string; description: string } = $props();

// Prefer the deployment's configured public origin; behind a proxy without
// one, fall back to the request origin (adapter-node needs ORIGIN pinned).
const shell = $derived(
  (
    page.data as {
      shell?: {
        appName?: string | null;
        brand?: Brand | null;
        origin?: string | null;
      };
    }
  ).shell,
);
const origin = $derived(shell?.origin ?? page.url.origin);
const appName = $derived(shell?.appName ?? 'Iolaus');
// Search filters and cursors are not separate canonical pages.
const canonical = $derived(`${origin}${page.url.pathname}`);
const image = $derived(`${origin}${shell?.brand?.shareCard ?? '/og-card.png'}`);
</script>

<svelte:head>
  <link rel="canonical" href={canonical} />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content={appName} />
  <meta property="og:title" content={title} />
  <meta property="og:description" content={description} />
  <meta property="og:url" content={canonical} />
  <meta property="og:image" content={image} />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content={`${appName}: Find work that fits your skills.`} />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content={title} />
  <meta name="twitter:description" content={description} />
  <meta name="twitter:image" content={image} />
</svelte:head>
