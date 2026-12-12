import { useState } from 'preact/hooks';
import { DAY, timeAgo } from '../lib/dates';
import { purgeTasks, restoreTasks, state } from '../lib/store';
import { Button, ConfirmDialog, EmptyState, PageHeader, PriorityBadge } from '../ui/primitives';

export function Trash() {
  const deleted = state.value.tasks.filter((t) => t.deletedAt != null).sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
  const [confirm, setConfirm] = useState<string[] | null>(null);
  return (
    <div>
      <PageHeader
        title="Trash"
        description="Deleted tasks are kept for 30 days, then removed for good."
        actions={
          deleted.length > 0 && (
            <Button variant="danger" icon="trash" onClick={() => setConfirm(deleted.map((t) => t.id))}>
              Empty Trash
            </Button>
          )
        }
      />
      <div class="rounded-md border border-divider">
        {deleted.length === 0 ? (
          <EmptyState icon="trash" title="Trash is empty" body="Deleted tasks show up here so you can restore them." />
        ) : (
          <ul>
            {deleted.map((t) => {
              const daysLeft = Math.max(0, 30 - Math.floor((Date.now() - (t.deletedAt ?? 0)) / DAY));
              return (
                <li key={t.id} class="flex flex-wrap items-center gap-3 border-b border-divider px-4 py-3 last:border-b-0">
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-sm font-medium">{t.title}</p>
                    <p class="mt-0.5 text-xs text-secondary">
                      <span class="font-mono text-mute">TM-{t.seq}</span> · Deleted {timeAgo(t.deletedAt ?? 0)} · {daysLeft} day{daysLeft === 1 ? '' : 's'} left
                    </p>
                  </div>
                  <PriorityBadge priority={t.priority} />
                  <Button size="sm" icon="undo" onClick={() => restoreTasks([t.id])}>
                    Restore
                  </Button>
                  <Button size="sm" variant="ghost" class="text-danger hover:text-danger" onClick={() => setConfirm([t.id])}>
                    Delete Forever
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <ConfirmDialog
        open={confirm != null}
        title={confirm && confirm.length > 1 ? `Delete ${confirm.length} tasks forever?` : 'Delete this task forever?'}
        body="This removes them from Trash. You can still undo right after."
        confirmLabel="Delete Forever"
        onConfirm={() => confirm && purgeTasks(confirm)}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}
