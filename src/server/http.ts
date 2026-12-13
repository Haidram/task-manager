import type { APIContext } from 'astro';

export function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export function error(status: number, message: string): Response {
  return json({ error: message }, status);
}

/** Reject cross-site state-changing requests (defence in depth on top of SameSite cookies). */
export function sameOrigin(ctx: APIContext): boolean {
  if (ctx.request.method === 'GET' || ctx.request.method === 'HEAD') return true;
  const origin = ctx.request.headers.get('origin');
  return origin === ctx.url.origin;
}

export async function readJson<T>(ctx: APIContext): Promise<T | null> {
  try {
    return (await ctx.request.json()) as T;
  } catch {
    return null;
  }
}
