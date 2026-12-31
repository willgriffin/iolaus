import { recordSentApplicationAction } from '$lib/server/admin-resource-route';
import type { Actions } from './$types';

export const actions: Actions = {
  // "Add one I already sent" (#454). Returns the application to open: a new
  // one in Submitted, or the one the owner already had for that posting.
  record: async ({ locals, request }) =>
    await recordSentApplicationAction(request, locals),
};
