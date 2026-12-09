import { error } from '@sveltejs/kit';
import {
  advertisesHostedSecurityContact,
  securityTxt,
} from '$lib/security-txt';
import {
  getConfiguredPublicOrigin,
  isSharedHosted,
} from '$lib/server/app-config';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ url }) => {
  const origin = getConfiguredPublicOrigin() ?? url.origin;
  // Self-hosted installs must not advertise the hosted beta's contacts.
  if (!isSharedHosted() || !advertisesHostedSecurityContact(origin))
    error(404, 'Not found');
  return new Response(securityTxt(origin), {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=3600',
    },
  });
};
