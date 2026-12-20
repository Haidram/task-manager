import { useState } from 'preact/hooks';
import { fromLocalInput, MINUTE, toLocalInput } from '../lib/dates';
import type { DayPlanBlock } from '../lib/day-plan';
import { useBackDismiss } from '../lib/mobile';
import { Button, Dialog, Segmented } from '../ui/primitives';
import { EntryDate } from './EntryDatePanel';
import { useEntryViewport } from './TaskEntry';

export type PlanTiming = { startAt: number | null; dueAt: number };

export function PlanTimingDialog({ block, close, stage }: {
  block: DayPlanBlock;
  close: () => void;
  stage: (value: PlanTiming | null) => void;
}) {
  useBackDismiss(true, close);
  useEntryViewport(true);
  const [mode, setMode] = useState<'range' | 'deadline'>(block.startAt == null && block.dueAt != null ? 'deadline' : 'range');
  const [start, setStart] = useState(block.startAt);
  const [end, setEnd] = useState(block.endAt);
  const [deadline, setDeadline] = useState(block.dueAt ?? null);
  const range = mode === 'range';
  const invalid = range && start != null && end != null && end <= start;
  const due = range ? end : deadline;
  const disabled = due == null || (range && start == null) || invalid;

  return <Dialog open title="Edit times" onClose={close} className="sheet-dialog plan-timing"
    footer={<>
      <Button onClick={close}>Cancel</Button>
      <Button variant="primary" disabled={disabled} onClick={() => {
        if (!disabled && due != null) stage({ startAt: range ? start : null, dueAt: due });
      }}>Save times</Button>
    </>}>
    <div class="plan-timing-body">
      <h3>{block.title}</h3>
      <Segmented label="Schedule type" value={mode} onChange={setMode}
        options={[{ value: 'range', label: 'Start & end' }, { value: 'deadline', label: 'Deadline' }]} />
      <div class="entry-rows">
        {range ? <>
          <EntryDate label="Start" type="datetime-local" value={toLocalInput(start)} onChange={(value) => {
            const next = fromLocalInput(value);
            setStart(next);
            if (next != null && end == null) setEnd(next + block.durationMin * MINUTE);
          }} />
          <EntryDate label="End" type="datetime-local" value={toLocalInput(end)} onChange={(value) => setEnd(fromLocalInput(value))} />
        </> : <EntryDate label="Deadline" type="datetime-local" value={toLocalInput(deadline)} onChange={(value) => setDeadline(fromLocalInput(value))} />}
      </div>
      {invalid && <p role="alert" class="text-danger">End must be after start.</p>}
      <p class="text-secondary">Changes are saved to the task when you apply the plan.</p>
      {block.startAt != null && <button type="button" class="text-accent" onClick={() => stage(null)}>Leave out of plan</button>}
    </div>
  </Dialog>;
}
