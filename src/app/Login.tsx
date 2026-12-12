import { useEffect, useState } from 'preact/hooks';
import { readSession, signIn } from './lib/session';
import { Button } from './ui/primitives';

function safeNext(): string {
  const next = new URL(window.location.href).searchParams.get('next') ?? '/app';
  // Only allow same-site app paths.
  return next.startsWith('/app') && !next.startsWith('//') ? next : '/app';
}

export default function Login() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [errors, setErrors] = useState<{ name?: string; email?: string }>({});
  const [pending, setPending] = useState(false);
  // Until hydrated, keep submit disabled so the browser never does a native GET with the email in the URL.
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (readSession()) window.location.replace(safeNext());
    else setReady(true);
  }, []);

  const submit = (e: Event) => {
    e.preventDefault();
    const next: typeof errors = {};
    if (!name.trim()) next.name = 'Enter your name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) next.email = 'Enter a valid email, like name@example.com.';
    setErrors(next);
    if (next.name || next.email) {
      document.getElementById(next.name ? 'login-name' : 'login-email')?.focus();
      return;
    }
    setPending(true);
    signIn({ name: name.trim(), email: email.trim() });
    window.location.href = safeNext();
  };

  return (
    <form onSubmit={submit} method="post" noValidate class="space-y-4" data-ready={ready ? 'true' : undefined}>
      <div>
        <label for="login-name" class="label">
          Name
        </label>
        <input
          id="login-name"
          name="name"
          autocomplete="name"
          class="field h-10"
          placeholder="Ada Lovelace…"
          value={name}
          aria-invalid={errors.name ? 'true' : undefined}
          aria-describedby={errors.name ? 'login-name-err' : undefined}
          onInput={(e) => setName(e.currentTarget.value)}
        />
        {errors.name && (
          <p id="login-name-err" class="mt-1 text-sm text-danger">
            {errors.name}
          </p>
        )}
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
          aria-invalid={errors.email ? 'true' : undefined}
          aria-describedby={errors.email ? 'login-email-err' : undefined}
          onInput={(e) => setEmail(e.currentTarget.value)}
        />
        {errors.email && (
          <p id="login-email-err" class="mt-1 text-sm text-danger">
            {errors.email}
          </p>
        )}
      </div>
      <Button variant="primary" type="submit" class="h-10 w-full" disabled={pending || !ready}>
        {pending ? 'Signing In…' : 'Continue'}
      </Button>
    </form>
  );
}
