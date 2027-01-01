import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vitest/config';

/**
 * The application suite is SSR-oriented. This isolated browser configuration
 * exercises client-only Svelte lifecycle behavior without changing that
 * server-test contract.
 */
export default defineConfig({
  plugins: [sveltekit()],
  resolve: {
    conditions: ['browser'],
  },
  test: {
    environment: 'happy-dom',
    include: [
      'src/lib/components/sources/*.browser.spec.ts',
      'src/lib/components/SearchTriageRace.browser.spec.ts',
      'src/lib/components/admin/AdminOverview.browser.spec.ts',
      'src/lib/components/admin/CareerResume.browser.spec.ts',
      'src/lib/components/admin/ApplicationOpportunityOverview.browser.spec.ts',
      'src/lib/components/admin/AdminResourcePageHeader.browser.spec.ts',
      'src/lib/components/admin/AdminRecordViewPageHeader.browser.spec.ts',
      'src/lib/components/admin/ResumeImport.browser.spec.ts',
      'src/routes/admin/applications/*/application-review-page.browser.spec.ts',
    ],
  },
});
