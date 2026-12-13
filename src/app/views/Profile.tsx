import { useState } from 'preact/hooks';
import { deleteAccount, liveTasks, state, toast, updateProfile } from '../lib/store';
import { computeInsights, isDone } from '../lib/tasks';
import { SELF_ID } from '../lib/types';
import { Avatar, Button, Card, ConfirmDialog, PageHeader } from '../ui/primitives';

export function Profile() {
  const s = state.value;
  const [name, setName] = useState(s.profile.name);
  const email = s.profile.email;
  const [title, setTitle] = useState(s.profile.title);
  const [errors, setErrors] = useState<{ name?: string }>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const mine = liveTasks.value.filter((t) => t.assigneeId === SELF_ID);
  const stats = computeInsights(mine, 30, Date.now(), s.settings.weekStart);
  const dirty = name !== s.profile.name || title !== s.profile.title;

  const save = (e: Event) => {
    e.preventDefault();
    const next: typeof errors = {};
    if (!name.trim()) next.name = 'Enter your name.';
    setErrors(next);
    if (next.name) {
      document.getElementById('profile-name')?.focus();
      return;
    }
    updateProfile({ name: name.trim(), title: title.trim() });
    toast('Profile saved');
  };

  return (
    <div class="max-w-3xl">
      <PageHeader title="Profile" description="How you appear to your team." />
      <Card>
        <div class="flex items-center gap-4 border-b border-divider px-5 py-5">
          <Avatar member={s.members.find((m) => m.id === SELF_ID)} size={56} />
          <div class="min-w-0">
            <p class="truncate text-lg font-semibold tracking-tight">{s.profile.name}</p>
            <p class="truncate text-sm text-secondary">{s.profile.title || s.profile.email}</p>
          </div>
        </div>
        <form onSubmit={save} class="space-y-4 px-5 py-5" noValidate>
          <div>
            <label for="profile-name" class="label">
              Name
            </label>
            <input id="profile-name" name="name" autocomplete="name" class="field" value={name} aria-invalid={errors.name ? 'true' : undefined} aria-describedby={errors.name ? 'name-err' : undefined} onInput={(e) => setName(e.currentTarget.value)} />
            {errors.name && <p id="name-err" class="mt-1 text-sm text-danger">{errors.name}</p>}
          </div>
          <div>
            <label for="profile-email" class="label">
              Email
            </label>
            <input id="profile-email" name="email" type="email" class="field opacity-70" value={email} readOnly aria-describedby="email-help" />
            <p id="email-help" class="mt-1 text-xs text-mute">Your sign-in email comes from your Google or Microsoft account.</p>
          </div>
          <div>
            <label for="profile-title" class="label">
              Role
            </label>
            <input id="profile-title" name="title" autocomplete="organization-title" class="field" placeholder="e.g. Product Designer…" value={title} onInput={(e) => setTitle(e.currentTarget.value)} />
          </div>
          <div class="flex justify-end">
            <Button type="submit" variant="primary" disabled={!dirty}>
              Save Profile
            </Button>
          </div>
        </form>
      </Card>

      <div class="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ['Open tasks', mine.filter((t) => !isDone(t)).length],
          ['Done (30 days)', stats.completedCount],
          ['On-time rate', stats.onTimeRate == null ? '—' : `${Math.round(stats.onTimeRate * 100)}%`],
          ['Overdue', stats.overdueNow],
        ].map(([label, value]) => (
          <div key={label} class="rounded-md border border-divider p-4">
            <p class="text-[13px] text-secondary">{label}</p>
            <p class="mt-1 text-2xl font-semibold tracking-[-0.04em] tabular-nums">{value}</p>
          </div>
        ))}
      </div>

      <section aria-labelledby="danger-title" class="mt-8 rounded-md border border-danger/40 p-5">
        <h2 id="danger-title" class="text-base font-semibold">Delete account</h2>
        <p class="mt-1 text-sm text-secondary">
          Permanently deletes your account, connected mailboxes, imported email and the tasks saved in this browser. This can’t be undone.
        </p>
        <Button variant="danger" class="mt-4" onClick={() => setConfirmDelete(true)}>
          Delete Account…
        </Button>
      </section>
      <ConfirmDialog
        open={confirmDelete}
        title="Delete your account?"
        body="Your account, connected mailboxes and imported email are deleted from the server, and your tasks are removed from this browser. Gmail access is revoked. This can’t be undone."
        confirmLabel="Delete Account"
        onConfirm={() => {
          deleteAccount().catch((err) => toast(err instanceof Error ? err.message : 'Could not delete your account.', { kind: 'error' }));
        }}
        onClose={() => setConfirmDelete(false)}
      />
    </div>
  );
}
