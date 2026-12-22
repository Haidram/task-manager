import { GoogleMark, MicrosoftMark } from './ui/provider-marks';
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
