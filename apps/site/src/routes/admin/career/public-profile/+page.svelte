<script lang="ts">
import type { SubmitFunction } from '@sveltejs/kit';
import { getContext } from 'svelte';
import { enhance } from '$app/forms';
import {
  ADMIN_HEADER_ACTIONS,
  type AdminHeaderActions,
} from '$lib/admin/header-actions';
import { adminBackLink } from '$lib/admin/navigation';
import AdminBackLink from '$lib/components/admin/AdminBackLink.svelte';
import { PUBLIC_PROFILE_DEFAULT_VISIBILITY } from '$lib/public-profile-contract';

let { data, form } = $props();
let identity = $derived(data.identity);
let selectedProfile = $derived(
  identity?.candidateProfileId || data.profiles[0]?.id || '',
);
// The config list follows the resume source the owner has selected.
let pickedProfile = $state<string | null>(null);
let activeProfile = $derived(pickedProfile ?? selectedProfile);
let pdfConfigs = $derived(
  data.tailoringConfigs.filter((config) => config.profileId === activeProfile),
);
// An update starts from the choices of the version last reviewed; a first
// prepare keeps contact details off and every section on.
let visibility = $derived(
  data.previousVisibility ?? PUBLIC_PROFILE_DEFAULT_VISIBILITY,
);
let feedback = $derived(form as { error?: string } | null);
let busy = $state<'prepare' | 'unpublish' | null>(null);
let localError = $state('');
const backLink = adminBackLink('Resume', '/admin/career');
const adminHeader = getContext<AdminHeaderActions | undefined>(
  ADMIN_HEADER_ACTIONS,
);
$effect(() => adminHeader?.register(publicProfileHeaderActions));
const submit: SubmitFunction = ({ cancel, submitter }) => {
  const action =
    submitter?.getAttribute('value') === 'unpublish' ? 'unpublish' : 'prepare';
  if (busy) {
    cancel();
    return;
  }
  busy = action;
  localError = '';
  return async ({ result, update }) => {
    if (result.type === 'failure')
      localError =
        typeof result.data?.error === 'string'
          ? result.data.error
          : 'Could not save your public profile settings.';
    await update({ reset: false });
    busy = null;
  };
};
</script>

{#snippet publicProfileHeaderActions()}
  <AdminBackLink {...backLink} />
{/snippet}

<svelte:head><title>Public profile</title><meta name="robots" content="noindex, nofollow" /></svelte:head>
<main aria-labelledby="public-profile-title">
  <h1 id="public-profile-title" class="sr-only">Public profile</h1>
  {#if !adminHeader}
    <a class="embedded-back" href={backLink.href} title={backLink.title}>{backLink.label}</a>
  {/if}
  {#if localError || feedback?.error}<p class="error" role="alert">{localError || feedback?.error}</p>{/if}
  {#if identity?.status === 'published'}
    <section class="status"><h2>Published</h2>{#if data.publicUrl}<p><a href={data.publicUrl} target="_blank" rel="noopener noreferrer">Open your public profile</a></p>{/if}<p>Private edits do not change this version. Prepare and publish a new preview when you are ready.</p><form method="POST" action="?/unpublish" use:enhance={submit}><input type="hidden" name="expectedRevision" value={identity.revision} /><button class="secondary" type="submit" value="unpublish" disabled={busy !== null}>{busy === 'unpublish' ? 'Unpublishing…' : 'Unpublish profile'}</button></form><p class="warning">Unpublishing removes this page and PDF. Copies people already downloaded cannot be recalled.</p></section>
  {:else if identity?.status === 'unpublished'}<p class="status">Your previous public profile is unpublished. Prepare a new version to share it again.</p>{/if}
  {#if data.prepared}<p class="status"><a href={`/admin/career/public-profile/preview/${data.prepared.id}`}>Continue reviewing your prepared version</a></p>{/if}
  {#if !data.profiles.length}<section><h2>Set up your resume first</h2><p>Add a profile and resume content before creating a public profile.</p><a href="/admin/career">Go to your resume</a></section>
  {:else}
    <form class="settings" method="POST" action="?/prepare" use:enhance={submit} aria-busy={busy === 'prepare'}>
      <h2>{identity ? 'Prepare an update' : 'Prepare your public profile'}</h2>
      <label>Public handle <input name="handle" required minlength="3" maxlength="63" pattern={'[a-z][a-z0-9\\-]*'} value={identity?.handle ?? ''} readonly={!!identity} aria-describedby="handle-help" /></label><p id="handle-help">Lowercase letters, numbers, and single hyphens. Your first reserved handle cannot be changed.</p>
      <label>Resume source <select name="profileId" onchange={(event) => (pickedProfile = event.currentTarget.value)}>{#each data.profiles as profile}<option value={profile.id} selected={profile.id === activeProfile}>{profile.label}</option>{/each}</select></label>
      <label>PDF tailoring <select name="pdfTailoringId" aria-describedby="pdf-tailoring-help"><option value="">None: the PDF shows everything on the page</option>{#each pdfConfigs as config (config.id)}<option value={config.id}>{config.label}</option>{/each}</select></label><p id="pdf-tailoring-help">Optional. A tailoring config shortens the PDF only; your public page keeps the full record. Only its selection and limits apply, not its headline or summary.</p>
      <fieldset><legend>Contact details</legend><label><input type="checkbox" name="email" checked={visibility.contacts.email} /> Email</label><label><input type="checkbox" name="phone" checked={visibility.contacts.phone} /> Phone</label><label><input type="checkbox" name="location" checked={visibility.contacts.location} /> Location</label><label><input type="checkbox" name="links" checked={visibility.contacts.links} /> External links</label><p>{data.previousVisibility ? 'Contact details start as they are in the version you last reviewed.' : 'Contact details are off by default.'}</p></fieldset>
      <fieldset><legend>Sections</legend><label><input type="checkbox" name="experience" checked={visibility.sections.experience} /> Experience</label><label><input type="checkbox" name="education" checked={visibility.sections.education} /> Education</label><label><input type="checkbox" name="skills" checked={visibility.sections.skills} /> Skills</label><label><input type="checkbox" name="other" checked={visibility.sections.other} /> Additional experience</label>{#if data.previousVisibility}<p>Sections start as they are in the version you last reviewed. A section that had nothing to show starts off.</p>{/if}</fieldset>
      <button type="submit" disabled={busy !== null}>{busy === 'prepare' ? 'Generating preview…' : 'Generate preview'}</button>
    </form>
  {/if}
</main>

<style>main { max-width: 46rem; margin: 0 auto; padding: clamp(1rem, 4vw, 3rem); } h2,p { margin: 0 0 .75rem; } .settings,.status,section { display: grid; gap: .75rem; padding: 1rem; margin: 1rem 0; border-radius: .5rem; background: var(--smrt-color-surface-container-low, #f8fafc); } label { display: grid; gap: .35rem; } fieldset label { display: flex; align-items: center; gap: .5rem; min-height: 2rem; } input,select { min-height: 44px; padding: .5rem; font: inherit; } input[type="checkbox"] { min-height: auto; } button { min-height: 44px; width: fit-content; padding: .6rem 1rem; font: inherit; border: 0; border-radius: .35rem; color: var(--smrt-color-on-primary, white); background: var(--smrt-color-primary, #075985); cursor: pointer; } .secondary { background: var(--smrt-color-error, #b91c1c); } .warning,.error { color: var(--smrt-color-error, #b91c1c); } a { color: var(--smrt-color-primary, #075985); overflow-wrap: anywhere; } .embedded-back { display:inline-block; margin-bottom:1rem; } .sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }</style>
