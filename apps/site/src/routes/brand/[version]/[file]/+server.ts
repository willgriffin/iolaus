import { getBrandFiles } from '$lib/server/brand';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ params }) => {
  const brand = getBrandFiles();
  const file = brand?.files.get(params.file);
  // Another replica may already have the file, so a miss must not stick either.
  if (!brand || !file)
    return new Response('Not found', {
      headers: { 'cache-control': 'no-store' },
      status: 404,
    });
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
