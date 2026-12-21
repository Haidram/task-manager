import { useEffect, useState } from 'preact/hooks';
import { fetchMe, LAST_USER_KEY } from './lib/session';
import { invalidateCalendar } from './lib/calendar-privacy';
import { Button, buttonClass } from './ui/primitives';

const ERRORS: Record<string, string> = {
  not_allowed: 'That account can’t sign in here. Try a different account.',
  rate_limited: 'Too many sign-in attempts. Wait a few minutes, then try again.',
  unverified: 'That account’s email address isn’t verified. Verify it with the provider or use another account.',
  denied: 'Sign-in was cancelled. Try again when you’re ready.',
  not_configured: 'That sign-in option isn’t set up yet. Ask your admin to add the OAuth credentials.',
  oauth_failed: 'Sign-in couldn’t be completed. Try again.',
};

function nextPath(): string {
  const next = new URL(window.location.href).searchParams.get('next') ?? '/app';
  // Only allow same-site app paths.
  return next.startsWith('/app') && !next.startsWith('//') ? next : '/app';
}

interface Config {
  providers: { google: boolean; microsoft: boolean };
  devLogin: boolean;
}

export default function Login() {
  const [config, setConfig] = useState<Config | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    invalidateCalendar();
    // Whoever signs in next, the app checks with the server before opening a local copy.
    try {
      localStorage.removeItem(LAST_USER_KEY);
    } catch {
      /* ignore */
    }
    const code = new URL(window.location.href).searchParams.get('error');
    if (code) setError(ERRORS[code] ?? ERRORS.oauth_failed ?? null);
    fetchMe()
      .then((user) => {
        if (user) window.location.replace(nextPath());
      })
      .catch(() => {});
    fetch('/api/config')
      .then((r) => r.json() as Promise<Config>)
      .then((c) => {
        setConfig(c);
        setReady(true);
      })
      .catch(() => {
        setError('Can’t reach the server. Check your connection and reload.');
        setReady(true);
      });
  }, []);

  const start = (provider: 'google' | 'microsoft') => `/api/oauth/${provider}/start?purpose=login&next=${encodeURIComponent(nextPath())}`;
  const noProviders = config && !config.providers.google && !config.providers.microsoft;

  return (
    <div class="space-y-4" data-ready={ready ? 'true' : undefined}>
      {error && (
        <p role="alert" class="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}
      {!config ? (
        <div class="space-y-3" aria-busy="true">
          <div class="h-11 animate-shimmer rounded-sm bg-hover" />
          <div class="h-11 animate-shimmer rounded-sm bg-hover" />
          <p class="sr-only" role="status">
            Loading…
          </p>
        </div>
      ) : (
        <>
          {config.providers.google && (
            <a href={start('google')} class={buttonClass('secondary', 'md', 'h-11 w-full gap-3')}>
              <GoogleMark />
              Continue with Google
            </a>
          )}
          {config.providers.microsoft && (
            <a href={start('microsoft')} class={buttonClass('secondary', 'md', 'h-11 w-full gap-3')}>
              <MicrosoftMark />
              Continue with Microsoft
            </a>
          )}
          {noProviders && !config.devLogin && (
            <p class="text-sm text-secondary">Sign-in isn’t set up yet. An admin needs to add the Google or Microsoft OAuth credentials.</p>
          )}
          {config.devLogin && <DevLogin onError={setError} />}
        </>
      )}
    </div>
  );
}

/** Local development only: the server rejects this outside `astro dev`. */
function DevLogin({ onError }: { onError: (msg: string | null) => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  return (
    <form
      method="post"
      class="space-y-3 border-t border-divider pt-4"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
          onError('Enter a valid email, like name@example.com.');
          document.getElementById('login-email')?.focus();
          return;
        }
        setPending(true);
        onError(null);
        const res = await fetch('/api/auth/dev-login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: name.trim(), email: email.trim() }),
        });
        if (res.ok) window.location.href = nextPath();
        else {
          setPending(false);
          onError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Sign-in failed. Try again.');
        }
      }}
    >
      <p class="text-xs font-medium text-warning">Development sign-in (local only)</p>
      <div>
        <label for="login-name" class="label">
          Name
        </label>
        <input id="login-name" name="name" autocomplete="name" class="field h-10" placeholder="Ada Lovelace…" value={name} onInput={(e) => setName(e.currentTarget.value)} />
      </div>
      <div>
        <label for="login-email" class="label">
          Email
        </label>
        <input
          id="login-email"
          name="email"
          type="email"
          inputMode="email"
          autocomplete="email"
          spellcheck={false}
          class="field h-10"
          placeholder="ada@example.com…"
          value={email}
          onInput={(e) => setEmail(e.currentTarget.value)}
        />
      </div>
      <Button variant="primary" type="submit" class="h-10 w-full" disabled={pending}>
        {pending ? 'Signing In…' : 'Continue'}
      </Button>
    </form>
  );
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

function MicrosoftMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 23 23" aria-hidden="true">
      <path fill="#f35325" d="M1 1h10v10H1z" />
      <path fill="#81bc06" d="M12 1h10v10H12z" />
      <path fill="#05a6f0" d="M1 12h10v10H1z" />
      <path fill="#ffba08" d="M12 12h10v10H12z" />
    </svg>
  );
}
