import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { fail, redirect } from '@sveltejs/kit';
import { getAppConfig } from '$lib/server/app-config';
import {
  applicationRuntime,
  getLocalApplicationRuntime,
} from '$lib/server/application-runtime';
import { sessionCookieName } from '$lib/server/auth';
import {
  getIolausSourceRoot,
  IOLAUS_APPLICATION_ID,
  resolveIolausLocalRuntimePaths,
} from '$lib/server/runtime-paths';
import {
  resolveApplicationId,
  resolveApplicationStateRoot,
} from '../../../../../scripts/smrt-runtime-identity.mjs';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url, locals }) => {
  if (locals.user) throw redirect(303, '/');
  const { appName } = getAppConfig();
  if (applicationRuntime.profile !== 'local') {
    return { appName, available: false, token: '', desktop: false };
  }
  if (process.env.SMRT_DESKTOP_OWNER_LINK_SECRET) {
    return { appName, available: false, token: '', desktop: true };
  }
  const runtime = await getLocalApplicationRuntime();
  const diagnostics = await runtime.diagnostics();
  return {
    appName,
    desktop: false,
    available: diagnostics.bootstrap.status !== 'claimed',
    token: url.searchParams.get('token') || '',
  };
};

export const actions: Actions = {
  default: async (event) => {
    if (applicationRuntime.profile !== 'local') {
      return fail(404, { message: 'Local owner setup is disabled.' });
    }
    if (process.env.SMRT_DESKTOP_OWNER_LINK_SECRET) {
      return fail(404, { message: 'Quit and reopen Iolaus to sign in.' });
    }
    const form = await event.request.formData();
    const token = String(form.get('token') || '');
    const name = String(form.get('name') || '');
    const email = String(form.get('email') || '');
    if (!token || !name.trim() || !email.includes('@')) {
      return fail(400, {
        message: 'Please enter your name and a valid email address.',
      });
    }
    const runtime = await getLocalApplicationRuntime();
    let result: Awaited<ReturnType<typeof runtime.claimOwner>>;
    try {
      result = await runtime.claimOwner({
        token,
        name,
        email,
        userAgent: event.request.headers.get('user-agent') || undefined,
        ipAddress: event.getClientAddress(),
      });
    } catch {
      return fail(400, {
        message:
          'We could not finish setup. This setup page may have expired or already been used. Start the app again to try once more.',
      });
    }
    event.cookies.set(sessionCookieName, result.sessionId, {
      path: '/',
      httpOnly: true,
      secure: event.url.protocol === 'https:',
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60,
    });
    try {
      const appId = resolveApplicationId({
        sourceRoot: getIolausSourceRoot(),
        explicitId: process.env.SMRT_APP_ID || IOLAUS_APPLICATION_ID,
      });
      const dataDirectory = resolveIolausLocalRuntimePaths().root;
      rmSync(
        join(
          resolveApplicationStateRoot({
            appId,
            dataDirectory,
            sourceRoot: getIolausSourceRoot(),
          }),
          'onboarding.json',
        ),
        { force: true },
      );
      rmSync(
        join(
          resolveApplicationStateRoot({
            appId,
            dataDirectory,
            sourceRoot: getIolausSourceRoot(),
          }),
          'onboarding-launch.html',
        ),
        { force: true },
      );
    } catch {
      // The owner and session are authoritative; stale mode-0600 handoff files
      // only contain a token that now fails closed as already claimed.
    }
    throw redirect(303, '/admin/onboarding');
  },
};
