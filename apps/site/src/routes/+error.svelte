<script lang="ts">
import { page } from '$app/state';

const status = $derived(page.status);
const shell = $derived(
  (
    page.data as {
      shell?: {
        appName: string | null;
        publicCatalog: boolean;
        support: { href: string; label: string } | null;
      };
    }
  ).shell ?? null,
);
const appName = $derived(shell?.appName ?? 'JobGenius');
const notFound = $derived(status === 404);
const clientError = $derived(status >= 400 && status < 500 && !notFound);
const heading = $derived(
  notFound
    ? 'We could not find that page'
    : clientError
      ? 'That request could not be completed'
      : 'Something went wrong',
);
const detail = $derived(
  notFound
    ? 'The page may have moved, or the address may be mistyped.'
    : clientError
      ? 'You may need to sign in, adjust your request, or try again later.'
      : 'This is on our side. Please try again in a moment.',
);
</script>

<svelte:head>
  <title>{heading} | {appName}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<main class="error-page" aria-labelledby="error-heading">
  <p class="brand">{appName}</p>
  <p class="code" aria-hidden="true">{status}</p>
  <h1 id="error-heading">{heading}</h1>
  <p class="detail">{detail}</p>
  <nav class="actions" aria-label="Where to go next">
    <a class="primary" href="/">Go to the home page</a>
    {#if shell?.publicCatalog}
      <a href="/opportunities">Search opportunities</a>
    {/if}
  </nav>
  <p class="help">
    Still stuck?
    {#if shell?.support}
      Contact <a href={shell.support.href}>{shell.support.label}</a> or see the
    {:else}
      See the
    {/if}
    <a href="https://github.com/willgriffin/iolaus/blob/main/SUPPORT.md" rel="noopener">support guide</a>.
  </p>
</main>

<style>
  .error-page {
    min-block-size: 100vh;
    min-block-size: 100dvh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
    padding: 2rem 1.25rem;
    text-align: center;
    color: var(--ink);
    background: var(--bg);
  }
  .brand {
    margin: 0;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--accent-ink);
  }
  .code {
    margin: 0;
    font-family: var(--font-serif);
    font-size: clamp(3.5rem, 18vw, 6rem);
    line-height: 1;
    color: var(--accent);
  }
  h1 {
    margin: 0;
    font-family: var(--font-serif);
    font-size: clamp(1.4rem, 5vw, 2rem);
  }
  .detail {
    margin: 0;
    max-inline-size: 36rem;
    color: var(--ink-3);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 0.75rem;
    margin-block: 0.75rem;
  }
  .actions a {
    padding: 0.625rem 1rem;
    border: 1px solid var(--border-strong);
    border-radius: 0.5rem;
    color: var(--ink);
    text-decoration: none;
  }
  .actions a.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
  :global(:root[data-color-scheme='dark']) .actions a.primary {
    /* White on the lighter dark-mode accent is 2.6:1; dark ink clears AA. */
    color: var(--bg);
  }
  .help {
    margin: 0;
    max-inline-size: 36rem;
    color: var(--ink-3);
    font-size: var(--text-secondary);
  }
  .help a {
    color: var(--accent-ink);
  }
  a:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
