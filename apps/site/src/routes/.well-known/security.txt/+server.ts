import { securityTxt } from '$lib/security-txt';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = () =>
  new Response(securityTxt(), {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=3600',
    },
  });
