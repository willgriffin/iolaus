import { error } from '@sveltejs/kit';
import { getBrandFiles } from '$lib/server/brand';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ params }) => {
  const brand = getBrandFiles();
  const file = brand?.files.get(params.file);
  if (!brand || !file) error(404, 'Not found');
  return new Response(file.body, {
    headers: {
      // During a rollout a page from one replica can ask another for a version
      // it does not have. Answer with the current file, but do not let it stick.
      'cache-control':
        params.version === brand.version
          ? 'public, max-age=31536000, immutable'
          : 'no-store',
      // An SVG opened on its own must not run anything.
      'content-security-policy':
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'content-type': file.contentType,
      'x-content-type-options': 'nosniff',
    },
  });
};
