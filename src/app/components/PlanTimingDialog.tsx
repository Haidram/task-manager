import { useState } from 'preact/hooks';
import { fromLocalInput, MINUTE, toLocalInput } from '../lib/dates';
import type { DayPlanBlock } from '../lib/day-plan';
import { MOBILE_QUERY, useBackDismiss } from '../lib/mobile';
import { Button, Dialog, Segmented, useMedia } from '../ui/primitives';
import { EntryDate } from './EntryDatePanel';
import { useEntryViewport } from './TaskEntry';

export type PlanTiming = { startAt: number | null; dueAt: number };

export function PlanTimingDialog({ block, close, stage }: {
  block: DayPlanBlock;
  close: () => void;
  stage: (value: PlanTiming | null) => void;
}) {
  const small = useMedia(MOBILE_QUERY);
  useBackDismiss(small, close);
  useEntryViewport(small);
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
    <div class="plan-timing-body grid gap-4 p-5">
      <h3 class="text-base font-semibold break-words">{block.title}</h3>
      <Segmented label="Schedule type" value={mode} onChange={setMode}
        options={[{ value: 'range', label: 'Start & end' }, { value: 'deadline', label: 'Deadline' }]} />
      <div class={small ? 'entry-rows plan-timing-rows' : 'grid gap-4'}>
        {range ? <>
          <TimingDate small={small} label="Start" type="datetime-local" value={toLocalInput(start)} onChange={(value) => {
            const next = fromLocalInput(value);
            setStart(next);
            if (next != null) setEnd(next + (start != null && end != null && end > start ? end - start : block.durationMin * MINUTE));
          }} />
          <TimingDate small={small} label="End" type="datetime-local" value={toLocalInput(end)} onChange={(value) => setEnd(fromLocalInput(value))} />
        </> : <TimingDate small={small} label="Deadline" type="datetime-local" value={toLocalInput(deadline)} onChange={(value) => setDeadline(fromLocalInput(value))} />}
      </div>
      {invalid && <p role="alert" class="text-danger">End must be after start.</p>}
      <p class="text-secondary">Changes are saved to the task when you apply the plan.</p>
      {block.startAt != null && <button type="button" class="text-accent" onClick={() => stage(null)}>Leave out of plan</button>}
    </div>
  </Dialog>;
}

function TimingDate({ small, label, value, onChange }: {
  small: boolean;
  label: string;
  type: 'datetime-local';
  value: string;
  onChange: (value: string) => void;
}) {
  if (small) return <EntryDate inline label={label} type="datetime-local" value={value} onChange={onChange} />;
  return <label class="grid gap-1.5 text-xs text-secondary">
    {label}
    <input type="datetime-local" class="field w-full" value={value}
      onChange={(event) => onChange(event.currentTarget.value)} />
  </label>;
}
