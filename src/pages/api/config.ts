import type { APIRoute } from 'astro';
import { json } from '../../server/http';
import { isConfigured } from '../../server/oauth';

export const prerender = false;

/** Public: which sign-in options are available. */
export const GET: APIRoute = () =>
  json({
    providers: { google: isConfigured('google'), microsoft: isConfigured('microsoft') },
    // A name + email sign-in exists only on the local dev server, for development and tests.
    devLogin: import.meta.env.DEV,
  });
