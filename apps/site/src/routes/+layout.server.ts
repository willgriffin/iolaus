import type { Brand } from '$lib/brand';
import {
  getAppConfig,
  getConfiguredPublicOrigin,
  getPublicLinks,
  isSharedHosted,
} from '$lib/server/app-config';
import { getBrand } from '$lib/server/brand';
import type { LayoutServerLoad } from './$types';

const HOSTED_SUPPORT = {
  href: 'mailto:support@jobgeni.us',
  label: 'support@jobgeni.us',
};

type Shell = {
  appName: string | null;
  brand: Brand | null;
  origin: string | null;
  publicCatalog: boolean;
  support: { href: string; label: string } | null;
};

/** Non-secret shell facts for the error page and share metadata. */
// Optional so page data in other routes and specs need not carry it.
export const load: LayoutServerLoad = (): { shell?: Shell } => {
  try {
    const hosted = isSharedHosted();
    return {
      shell: {
        appName: getAppConfig().appName,
        brand: getBrand(),
        origin: getConfiguredPublicOrigin(),
        publicCatalog:
          hosted && process.env.IOLAUS_PUBLIC_SEARCH_ENABLED === 'true',
        support: getPublicLinks().support ?? (hosted ? HOSTED_SUPPORT : null),
      },
    };
  } catch {
    // A misconfigured install must still be able to render its error page.
    return {
      shell: {
        appName: null,
        brand: getBrand(),
        origin: null,
        publicCatalog: false,
        support: null,
      },
    };
  }
};
