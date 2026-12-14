import type { APIRoute } from 'astro';

// Google Search Console ownership check. Served on demand so Cloudflare's asset
// handling doesn't redirect away from the exact ".html" URL Google requests.
export const prerender = false;

export const GET: APIRoute = () =>
  new Response('google-site-verification: googled14aadf7bbe95898.html', {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
