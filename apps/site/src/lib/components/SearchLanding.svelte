<script lang="ts">
import { onMount } from 'svelte';
import CareerCategoryIcon from '$lib/components/CareerCategoryIcon.svelte';
import PublicSiteHeader from '$lib/components/PublicSiteHeader.svelte';
import {
  loadSearchDiscoveryPreferences,
  saveSearchDiscoveryPreferences,
  searchDiscoveryBrowserStorage,
} from '$lib/search-discovery-preferences';
import { interpretOpportunitySearch } from '$lib/search-interpretation';
import { canonicalSkillSlug } from '$lib/skill-canonical';
import { CAREER_SKILL_CATEGORIES } from '$lib/skill-vocabulary-data';

const MAX_SKILLS = 50;
const careerCategories = CAREER_SKILL_CATEGORIES.map((category) => ({
  ...category,
  skills: category.skills.filter(
    (skill, index, skills) =>
      skills.findIndex(
        (candidate) =>
          canonicalSkillSlug(candidate) === canonicalSkillSlug(skill),
      ) === index,
  ),
}));
const labels = new Map<string, string>();
for (const category of careerCategories)
  for (const skill of category.skills) {
    const slug = canonicalSkillSlug(skill);
    if (!labels.has(slug)) labels.set(slug, skill);
  }

let { appName, signedIn }: { appName: string; signedIn: boolean } = $props();
let query = $state('');
let category = $state('');
let manualSkills = $state<string[]>([]);
let excludedDerivedSkills = $state<string[]>([]);
let location = $state('');
let locationChosen = false;
let locationMessage = $state('');
let locationRevision = 0;
let locationRequestInFlight = $state(false);

const selectedCategory = $derived(
  careerCategories.find((item) => item.id === category) ?? null,
);
const interpretation = $derived(interpretOpportunitySearch(query));
const derivedSkills = $derived(interpretation.input.skills);
const selectedSkills = $derived(
  [...new Set([...manualSkills, ...derivedSkills])]
    .filter((skill) => !excludedDerivedSkills.includes(skill))
    .slice(0, MAX_SKILLS),
);
const activeChips = $derived(
  interpretation.chips.filter(
    (chip) => chip.kind !== 'skill' || selectedSkills.includes(chip.value),
  ),
);

function savePreferences() {
  saveSearchDiscoveryPreferences(searchDiscoveryBrowserStorage(), {
    category,
    skills: manualSkills,
    excludedDerivedSkills,
    location,
    locationChosen,
  });
}

function labelFor(skill: string): string {
  return labels.get(skill) ?? skill;
}

function toggleSkill(skill: string) {
  if (selectedSkills.includes(skill)) {
    manualSkills = manualSkills.filter((value) => value !== skill);
    if (derivedSkills.includes(skill))
      excludedDerivedSkills = [...new Set([...excludedDerivedSkills, skill])];
  } else if (selectedSkills.length < MAX_SKILLS) {
    manualSkills = [...new Set([...manualSkills, skill])];
    excludedDerivedSkills = excludedDerivedSkills.filter(
      (value) => value !== skill,
    );
  }
  savePreferences();
}

function chooseCategory(value: string) {
  category = value;
  savePreferences();
}

function resetSelectedSkills() {
  manualSkills = [];
  excludedDerivedSkills = [
    ...new Set([...excludedDerivedSkills, ...derivedSkills]),
  ];
  savePreferences();
}

function updateLocation(value: string) {
  location = value;
  locationChosen = true;
  locationRevision += 1;
  locationMessage = '';
  savePreferences();
}

async function useMyLocation() {
  if (locationRequestInFlight) return;
  if (!navigator.geolocation) {
    locationMessage =
      'Location is not available in this browser. Enter a city or region instead.';
    return;
  }
  locationRequestInFlight = true;
  locationMessage = 'Finding your location…';
  const revision = locationRevision;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 8_000);
  try {
    const position = await new Promise<GeolocationPosition>((resolve, reject) =>
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: false,
        timeout: 10_000,
        maximumAge: 300_000,
      }),
    );
    const response = await fetch(
      `/api/public/v1/location?latitude=${encodeURIComponent(position.coords.latitude)}&longitude=${encodeURIComponent(position.coords.longitude)}`,
      { signal: controller.signal },
    );
    const body = (await response.json()) as { location?: unknown };
    if (
      !response.ok ||
      typeof body.location !== 'string' ||
      !body.location.trim() ||
      body.location.trim().length > 120
    )
      throw new Error('Location lookup failed');
    if (locationRevision === revision) {
      location = body.location.trim();
      locationChosen = true;
      locationRevision += 1;
      savePreferences();
      locationMessage = 'Location added. You can edit it anytime.';
    }
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 1
    )
      locationMessage =
        'Location permission was not granted. Enter a city or region instead.';
    else
      locationMessage =
        'We could not determine your location. Enter a city or region instead.';
  } finally {
    window.clearTimeout(timeout);
    locationRequestInFlight = false;
  }
}

onMount(() => {
  const preferences = loadSearchDiscoveryPreferences(
    searchDiscoveryBrowserStorage(),
  );
  category = careerCategories.some((item) => item.id === preferences.category)
    ? preferences.category
    : careerCategories[0].id;
  manualSkills = preferences.skills;
  excludedDerivedSkills = preferences.excludedDerivedSkills;
  location = preferences.location;
  locationChosen = preferences.locationChosen;

  const revision = locationRevision;
  if (!locationChosen && navigator.permissions?.query)
    navigator.permissions
      .query({ name: 'geolocation' })
      .then((permission) => {
        if (
          permission.state === 'granted' &&
          !locationChosen &&
          locationRevision === revision &&
          !locationRequestInFlight
        )
          void useMyLocation();
      })
      .catch(() => undefined);
});
</script>

<PublicSiteHeader {signedIn}/>
<main class="search-home">
  <div class="content">
    <section class="hero" aria-labelledby="search-title">
      <svg class="hero-picture" viewBox="0 0 200 172" aria-hidden="true">
        <rect class="shape" stroke-width="11" x="14" y="12" width="104" height="148" rx="15"/>
        <path class="line" stroke-width="13" d="M40 44h44"/>
        <path class="line" stroke-width="11" d="M58 78h18M58 106h10M58 134h22"/>
        <circle class="dot" cx="38" cy="78" r="7.5"/><circle class="dot" cx="38" cy="106" r="7.5"/><circle class="dot" cx="38" cy="134" r="7.5"/>
        <circle class="shape" stroke-width="13" cx="128" cy="96" r="40"/>
        <path class="line" stroke-width="21" d="M160 130l24 26"/>
        <circle class="dot" cx="128" cy="96" r="11"/>
      </svg>
      <div>
        <h1 id="search-title">Find work that fits your skills.</h1>
        <p>Start with a role, then fine-tune the skills and location that matter to you.</p>
      </div>
    </section>

    <form id="discovery-search" action="/opportunities" method="GET" class="search-form" aria-label="Opportunity search">
      <div>
        <label for="search-query">What kind of work are you looking for?</label>
        <input id="search-query" name="search" type="search" bind:value={query} maxlength="1000" placeholder="e.g. remote welder, nurse, or data analyst" />
      </div>
      <div>
        <label for="search-location">Location <span>optional</span></label>
        <div class="location"><input id="search-location" name="location" value={location} oninput={(event) => updateLocation(event.currentTarget.value)} placeholder="Anywhere" maxlength="120" /><button type="button" onclick={useMyLocation} disabled={locationRequestInFlight}>{locationRequestInFlight ? 'Finding location…' : 'Use my location'}</button></div>
        {#if location}<button class="text-button" type="button" onclick={() => updateLocation('')}>Clear location</button>{/if}
        {#if locationMessage}<p class="location-message" aria-live="polite">{locationMessage}</p>{/if}
        <small class="location-credit">Location lookup: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a></small>
      </div>
      {#each selectedSkills as skill (skill)}
        <input type="hidden" name="skills" value={skill} />
      {/each}
      <input type="hidden" name="skills_mode" value="replace" />
      <input type="hidden" name="start" value="1" />
    </form>

    {#if query.trim() && activeChips.length}
      <aside class="interpretation" aria-live="polite">
        <strong>We found:</strong>
        <span>{[...new Set(activeChips.map((chip) => chip.label))].join(', ')}</span>
        {#if interpretation.warnings.length}<span class="warning">{interpretation.warnings[0]}</span>{/if}
      </aside>
    {/if}

    <section class="discovery" aria-labelledby="directory-title">
      <h2 id="directory-title">Explore skills across careers</h2>
      <div class="category-directory" role="group" aria-label="Career categories">
        {#each careerCategories as item (item.id)}
          <button type="button" aria-pressed={category === item.id} onclick={() => chooseCategory(item.id)}><CareerCategoryIcon id={item.id}/><span>{item.label}</span></button>
        {/each}
      </div>
      {#if selectedCategory}
        <section class="skills" aria-labelledby="skill-category-title">
          <h3 id="skill-category-title">{selectedCategory.label}</h3>
          <p>Select up to {MAX_SKILLS} skills to focus your results.</p>
          <div class="chips">
            {#each selectedCategory.skills as label (label)}
              {@const skill = canonicalSkillSlug(label)}
              <button type="button" aria-pressed={selectedSkills.includes(skill)} disabled={!selectedSkills.includes(skill) && selectedSkills.length >= MAX_SKILLS} onclick={() => toggleSkill(skill)}>{label}</button>
            {/each}
          </div>
        </section>
      {/if}
    </section>

    {#if selectedSkills.length}
      <section class="skills" aria-labelledby="selected-skills-title">
        <div class="selected-heading"><h2 id="selected-skills-title">Your selected skills <span>{selectedSkills.length}/{MAX_SKILLS}</span></h2><button class="text-button" type="button" onclick={resetSelectedSkills}>Reset skills</button></div>
        <div class="chips selected">{#each selectedSkills as skill (skill)}<button type="button" onclick={() => toggleSkill(skill)} aria-label={`Remove ${labelFor(skill)}`}>{labelFor(skill)} <span aria-hidden="true">×</span></button>{/each}</div>
      </section>
    {/if}
  </div>

  <div class="search-action"><div class="content"><span>{selectedSkills.length ? `${selectedSkills.length} ${selectedSkills.length === 1 ? 'skill' : 'skills'} selected` : 'Search by role, skills, or both'}</span><button class="search-button" type="submit" form="discovery-search">Search opportunities</button></div></div>
</main>

<style>
  .content { width:100%; max-width:76rem; margin:0 auto; padding-inline:1rem; }
  .search-home > .content { padding-block:clamp(1.25rem, 3.5vw, 2.75rem) 2.5rem; }
  h1, h2, h3 { margin:0; font-family:var(--font-heading, Georgia, 'Times New Roman', serif); line-height:1.1; text-wrap:balance; }
  h1 { font-size:clamp(2.2rem, 5.6vw, 4.2rem); line-height:1; letter-spacing:-.02em; }
  h2 { font-size:clamp(1.6rem, 3vw, 2.2rem); letter-spacing:-.01em; }
  h3 { font-size:1.35rem; }
  input, button { box-sizing:border-box; font:inherit; }
  button { cursor:pointer; }
  button:disabled { cursor:not-allowed; opacity:.55; }
  input::placeholder { color:var(--ink-3); opacity:1; }
  input:focus-visible, button:focus-visible, a:focus-visible { outline:3px solid var(--accent); outline-offset:2px; }

  /* Keyboard focus must not land behind the bar that stays at the bottom. */
  .search-home > .content :is(input, button, a) { scroll-margin-bottom:7rem; }

  .hero { display:grid; gap:.75rem clamp(1.1rem, 3vw, 2.5rem); align-items:center; margin-bottom:clamp(1.25rem, 3vw, 2.1rem); }
  .hero p { max-width:34rem; margin:.7rem 0 0; color:var(--ink-3); font-size:1.1rem; line-height:1.45; text-wrap:pretty; }
  .hero-picture { width:clamp(6rem, 16vw, 11rem); height:auto; }
  .shape { fill:var(--bg-elev); stroke:var(--accent); }
  .line { fill:none; stroke:var(--accent); stroke-linecap:round; stroke-linejoin:round; }
  .dot { fill:var(--accent); }
  @media (min-width:40rem) { .hero { grid-template-columns:auto 1fr; } }

  .search-form { display:grid; gap:1rem 1.15rem; }
  .search-form label { display:block; margin-bottom:.4rem; font-weight:700; }
  .search-form label span { color:var(--ink-3); font-weight:400; }
  .search-form input { width:100%; min-width:0; min-height:3.5rem; padding:.75rem 1.15rem; border:2px solid var(--ink-3); border-radius:999px; background:var(--bg-elev); color:var(--ink); text-overflow:ellipsis; }
  .search-form #search-query { border:3px solid var(--accent); }
  .location { display:flex; flex-wrap:wrap; gap:.5rem; }
  .location input { flex:1 1 12rem; }
  .location button { flex:0 1 auto; min-height:3.5rem; padding:0 1.1rem; border:2px solid var(--ink); border-radius:999px; background:transparent; color:var(--ink); font-weight:700; }
  .location button:hover:not(:disabled) { background:var(--ink); color:var(--bg); }
  .location-message { margin:.4rem 0 0; color:var(--ink-2); font-size:.95rem; }
  .location-credit { display:block; color:var(--ink-3); font-size:.875rem; }
  .location-credit a { display:inline-block; padding-block:.65rem; text-decoration:underline; }
  @media (max-width:25rem) { .location button { flex-grow:1; } }
  @media (min-width:52rem) { .search-form { grid-template-columns:1.25fr 1fr; align-items:start; } }

  .text-button { min-height:44px; padding:.2rem 0; color:var(--ink); text-decoration:underline; text-underline-offset:.2em; }
  .interpretation { display:flex; flex-wrap:wrap; gap:.25rem .5rem; margin-top:1rem; color:var(--ink); }
  .interpretation .warning { width:100%; color:var(--accent-ink); }

  .discovery { margin-top:clamp(1.9rem, 5vw, 3.5rem); }
  .discovery h2 { margin-bottom:1rem; }
  .category-directory { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:.7rem; }
  .category-directory button { display:grid; gap:.5rem; align-content:start; justify-items:start; min-height:7rem; padding:.85rem; border-radius:1.1rem; background:var(--bg-elev); color:var(--accent); line-height:1.2; text-align:left; overflow-wrap:anywhere; }
  .category-directory button span { color:var(--ink); font-weight:700; }
  .category-directory button:hover { background:var(--accent-soft); }
  .category-directory button[aria-pressed='true'] { background:var(--accent); color:var(--bg); }
  .category-directory button[aria-pressed='true'] span { color:inherit; }
  @media (max-width:24rem) { .category-directory button { padding:.75rem .6rem; font-size:.9rem; } }
  @media (min-width:35rem) { .category-directory { grid-template-columns:repeat(3, minmax(0, 1fr)); } }
  @media (min-width:52rem) { .category-directory { grid-template-columns:repeat(4, minmax(0, 1fr)); } }
  @media (min-width:68rem) { .category-directory { grid-template-columns:repeat(6, minmax(0, 1fr)); } }

  .skills { margin-top:clamp(1.25rem, 3vw, 2rem); }
  .skills p { margin:.3rem 0 .9rem; color:var(--ink-3); }
  .chips { display:flex; flex-wrap:wrap; gap:.5rem; }
  .chips button { display:inline-flex; align-items:center; gap:.5em; min-height:44px; padding:.4rem .95rem; border:2px solid var(--ink-3); border-radius:999px; color:var(--ink); line-height:1.15; text-align:left; }
  .chips button::before { content:''; flex:none; width:.7em; height:.7em; border:2px solid currentColor; border-radius:50%; }
  .chips button:hover:not(:disabled) { border-color:var(--accent); }
  .chips button[aria-pressed='true'] { border-color:var(--accent); background:var(--accent); color:var(--bg); font-weight:700; }
  .chips button[aria-pressed='true']::before { background:currentColor; }
  .chips.selected button { border-color:var(--accent); color:var(--accent-ink); font-weight:700; }
  .chips.selected button::before { display:none; }
  .chips.selected button span { font-size:1.3em; line-height:1; }
  .selected-heading { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0 1rem; margin-bottom:.4rem; }
  .selected-heading h2 { font-size:1.35rem; }
  .selected-heading h2 span { margin-left:.3rem; color:var(--ink-3); font:400 1rem var(--font-sans); }

  @media (forced-colors:active) {
    .category-directory button { border:2px solid ButtonText; }
    .category-directory button[aria-pressed='true'], .chips button[aria-pressed='true'] { forced-color-adjust:none; border-color:Highlight; background:Highlight; color:HighlightText; }
    .search-home button:focus-visible { outline-color:CanvasText; }
  }

  .search-action { position:sticky; bottom:0; z-index:2; border-top:2px solid var(--border-strong); background:var(--bg); }
  .search-action .content { display:flex; align-items:center; justify-content:space-between; gap:.75rem; padding-block:.65rem; }
  .search-action span { min-width:0; color:var(--ink-3); font-size:.95rem; line-height:1.3; }
  .search-button { flex:none; min-height:3.5rem; padding:0 clamp(1.1rem, 3vw, 1.8rem); border-radius:999px; background:var(--accent); color:var(--bg); font-weight:700; }
  /* The count is also in the selected skills heading. */
  @media (max-width:22rem) { .search-action .content { justify-content:flex-end; } .search-action span { display:none; } }
</style>
