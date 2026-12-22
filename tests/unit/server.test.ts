import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { isAllowed } from '../../src/server/auth';
import { decrypt, encrypt, sha256 } from '../../src/server/crypto';
import { type AccountRow, Budget, fetchGmail, fetchOutlook, publicAccount } from '../../src/server/mail';
import { authorizationUrl, safeNext, scopes } from '../../src/server/oauth';
import { DATA_LIMITS, validateChanges } from '../../src/server/userdata';

const account = (over: Partial<AccountRow> = {}): AccountRow => ({
  id: 'acc1',
  user_id: 'u1',
  provider: 'google',
  email: 'ada@example.com',
  access_token: 'enc',
  refresh_token: 'enc',
  expires_at: 0,
  filter_mode: 'starred',
  filter_value: '',
  last_sync_at: null,
  last_error: null,
  created_at: 1,
  ...over,
});

function mockFetch(routes: Record<string, unknown>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = decodeURIComponent(String(input));
      calls.push(url);
      const key = Object.keys(routes).find((k) => url.includes(k));
      if (!key) return new Response('not found', { status: 404 });
      return new Response(JSON.stringify(routes[key]), { status: 200 });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('token encryption', () => {
  test('round-trips and uses a fresh IV each time', async () => {
    const a = await encrypt('secret-token');
    const b = await encrypt('secret-token');
    expect(a).not.toBe(b);
    expect(a).not.toContain('secret-token');
    expect(await decrypt(a)).toBe('secret-token');
  });

  test('tampered ciphertext is rejected', async () => {
    const [iv, data] = (await encrypt('x')).split('.');
    const flipped = `${iv}.${(data ?? '').startsWith('A') ? 'B' : 'A'}${(data ?? '').slice(1)}`;
    await expect(decrypt(flipped)).rejects.toThrow();
  });

  test('session ids are hashed', async () => {
    expect(await sha256('abc')).toBe('ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0');
  });
});

describe('access control', () => {
  test('allow list matches exact emails and domains, case-insensitively', () => {
    expect(isAllowed('Ada@Example.com')).toBe(true);
    expect(isAllowed('mei@team.example')).toBe(true);
    expect(isAllowed('eve@example.com')).toBe(false);
    expect(isAllowed('eve@notteam.example.org')).toBe(false);
  });

  test('"*" lets everyone sign in, and an empty list lets nobody in', () => {
    const before = env.ALLOWED_EMAILS;
    try {
      env.ALLOWED_EMAILS = '*';
      expect(isAllowed('anyone@gmail.com')).toBe(true);
      env.ALLOWED_EMAILS = '';
      expect(isAllowed('ada@example.com')).toBe(false);
    } finally {
      env.ALLOWED_EMAILS = before;
    }
  });

  test('redirects stay inside the app', () => {
    expect(safeNext('/app/tasks?x=1', '/app')).toBe('/app/tasks?x=1');
    expect(safeNext('https://evil.example', '/app')).toBe('/app');
    expect(safeNext('//evil.example', '/app')).toBe('/app');
    expect(safeNext(null, '/app')).toBe('/app');
  });
});

describe('OAuth requests', () => {
  test('sign-in asks for identity only; connecting adds read-only mail access', () => {
    expect(scopes('google', 'login')).not.toContain('https://www.googleapis.com/auth/gmail.readonly');
    expect(scopes('google', 'connect')).toContain('https://www.googleapis.com/auth/gmail.readonly');
    expect(scopes('microsoft', 'connect')).toEqual(expect.arrayContaining(['Mail.Read', 'offline_access']));
    expect(scopes('microsoft', 'connect').some((s) => /send|readwrite/i.test(s))).toBe(false);
  });

  test('Gmail connect requests offline access with PKCE', () => {
    const url = authorizationUrl('google', 'connect', 'https://app.example', 'state123', 'verifier-verifier-verifier-verifier-1234');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('state')).toBe('state123');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('redirect_uri')).toBe('https://app.example/api/oauth/google/callback');
  });
});

describe('mail import', () => {
  test('Gmail: starred query, skips known ids, parses sender and entities', async () => {
    const calls = mockFetch({
      '/messages?': { messages: [{ id: 'm1' }, { id: 'm2' }] },
      '/messages/m2': {
        id: 'm2',
        snippet: 'Can we move it to Thursday? It&#39;s urgent &amp; important',
        internalDate: '1765500000000',
        payload: {
          headers: [
            { name: 'Subject', value: 'Reschedule interview' },
            { name: 'From', value: '"Priya Shah" <priya@northwind.example>' },
          ],
        },
      },
    });
    const { messages: out, partial } = await fetchGmail(account(), 'token', new Set(['m1']));
    expect(partial).toBe(false);
    expect(calls[0]).toContain('q=is:starred newer_than:60d');
    expect(calls.some((c) => c.includes('/messages/m1'))).toBe(false);
    expect(out).toEqual([
      {
        externalId: 'm2',
        fromName: 'Priya Shah',
        fromEmail: 'priya@northwind.example',
        subject: 'Reschedule interview',
        snippet: "Can we move it to Thursday? It's urgent & important",
        webUrl: 'https://mail.google.com/mail/?authuser=ada%40example.com#all/m2',
        receivedAt: 1765500000000,
      },
    ]);
  });

  test('Gmail: label filter builds a label query', async () => {
    const calls = mockFetch({ '/messages?': { messages: [] } });
    await fetchGmail(account({ filter_mode: 'label', filter_value: 'To-do' }), 'token', new Set());
    expect(calls[0]).toContain('q=label:"To-do" newer_than:60d');
  });

  test('Outlook: flagged messages are mapped', async () => {
    const calls = mockFetch({
      '/me/messages?': {
        value: [
          {
            id: 'o1',
            subject: 'Budget sign-off',
            bodyPreview: 'Please approve by Friday.',
            webLink: 'https://outlook.office365.com/owa/?ItemID=o1',
            receivedDateTime: '2026-12-10T09:30:00Z',
            from: { emailAddress: { name: 'Finance', address: 'finance@team.example' } },
          },
        ],
      },
    });
    const { messages: out } = await fetchOutlook(account({ provider: 'microsoft' }), 'token');
    expect(calls[0]).toContain("flag/flagStatus eq 'flagged' and receivedDateTime ge ");
    expect(out[0]).toMatchObject({ externalId: 'o1', fromName: 'Finance', subject: 'Budget sign-off', receivedAt: Date.parse('2026-12-10T09:30:00Z') });
  });

  test('Gmail: known ids are looked up only for the listed messages, and the subrequest budget is respected', async () => {
    const listed = Array.from({ length: 25 }, (_, i) => ({ id: `g${i}` }));
    const routes: Record<string, unknown> = { '/messages?': { messages: listed } };
    for (const { id } of listed) routes[`/messages/${id}?`] = { id, payload: { headers: [] } };
    const calls = mockFetch(routes);
    const asked: string[][] = [];
    const known = async (ids: string[]) => {
      asked.push(ids);
      return new Set(['g0', 'g1']);
    };
    const budget = new Budget(10);
    const first = await fetchGmail(account(), 'token', known, budget);
    expect(asked).toEqual([listed.map((m) => m.id)]);
    expect(calls).toHaveLength(10); // 1 list + 9 messages
    expect(budget.left).toBe(0);
    expect(first).toMatchObject({ partial: true });
    expect(first.messages.map((m) => m.externalId)).toEqual(['g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'g8', 'g9', 'g10']);
    // The next request resumes: everything imported so far is known, so only the rest is fetched.
    const done = new Set(['g0', 'g1', ...first.messages.map((m) => m.externalId)]);
    const second = await fetchGmail(account(), 'token', done, new Budget());
    expect(second.partial).toBe(false);
    expect(second.messages).toHaveLength(14);
  });

  test('Outlook: already imported messages are skipped without extra calls', async () => {
    const calls = mockFetch({ '/me/messages?': { value: [{ id: 'o1' }, { id: 'o2' }] } });
    const { messages } = await fetchOutlook(account({ provider: 'microsoft' }), 'token', new Set(['o1']));
    expect(messages.map((m) => m.externalId)).toEqual(['o2']);
    expect(calls).toHaveLength(1);
  });

  test('Outlook: a missing folder gives a clear error', async () => {
    mockFetch({ '/me/mailFolders?': { value: [] } });
    await expect(fetchOutlook(account({ provider: 'microsoft', filter_mode: 'label', filter_value: 'Tasks' }), 'token')).rejects.toThrow('No Outlook folder named “Tasks”');
  });

  test('tokens never reach the browser and custom labels are trimmed', () => {
    const shown = publicAccount(account({ access_token: 'SECRET', refresh_token: 'SECRET', label: '  Home  ' }));
    expect(JSON.stringify(shown)).not.toContain('SECRET');
    expect(shown.label).toBe('Home');
    expect(publicAccount(account()).label).toBe('');
  });
});

describe('task storage', () => {
  test('accepts well-formed changes', () => {
    const r = validateChanges({ state: { seq: 1 }, upserts: [{ id: 'abc_1', title: 'x' }], deletes: ['old-1'] });
    expect(typeof r).toBe('object');
    if (typeof r === 'object') {
      expect(r.upserts.map((u) => u.id)).toEqual(['abc_1']);
      expect(r.deletes).toEqual(['old-1']);
      expect(r.state).toEqual({ seq: 1 });
    }
  });

  test('rejects bad ids, oversized tasks and too many changes', () => {
    expect(validateChanges({ upserts: [{ id: '../x' }] })).toBeTypeOf('string');
    expect(validateChanges({ upserts: [{ title: 'no id' }] })).toBeTypeOf('string');
    expect(validateChanges({ deletes: [42] })).toBeTypeOf('string');
    expect(validateChanges({ state: [] })).toBeTypeOf('string');
    expect(validateChanges({ upserts: [{ id: 'big', description: 'x'.repeat(DATA_LIMITS.maxTaskBytes) }] })).toBeTypeOf('string');
    expect(validateChanges({ deletes: Array.from({ length: DATA_LIMITS.maxChangesPerRequest + 1 }, (_, i) => `t${i}`) })).toBeTypeOf('string');
    expect(validateChanges(null)).toBeTypeOf('string');
  });
});
