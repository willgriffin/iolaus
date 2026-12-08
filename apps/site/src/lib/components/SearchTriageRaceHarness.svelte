<script lang="ts">
import type {
  PublicOpportunity,
  PublicSearchInput,
} from '$lib/public-opportunity-contract.js';
import SearchTriage from './SearchTriage.svelte';

const facets = {
  skills: [],
  seniority: [],
  function: [],
  work_mode: [],
  employment_type: [],
  country: [],
};
let {
  input = {
    q: '',
    skills: [],
    seniority: [],
    function: [],
    work_mode: [],
    employment_type: [],
    country: [],
    limit: 20,
    sort: 'relevance',
  },
}: { input?: PublicSearchInput } = $props();
let page = $state({
  items: [] as PublicOpportunity[],
  next_cursor: null as string | null,
  total_estimate: 0,
  facets,
});
export function replaceDeck(
  items: PublicOpportunity[],
  nextCursor: string | null = null,
) {
  page = {
    items,
    next_cursor: nextCursor,
    total_estimate: items.length,
    facets,
  };
}
</script>

<SearchTriage {input} {page} interpretation={null} signedIn={false} submitted initialView="triage"/>
