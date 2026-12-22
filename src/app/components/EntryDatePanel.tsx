import { useState } from 'preact/hooks';
import { addDays, addMonths, dateKey, fromDateKey, formatMonthYear, isSameDay, startOfDay } from '../lib/dates';
import { state } from '../lib/store';
import { Icon } from '../ui/icons';
import { Button, IconButton, Popover } from '../ui/primitives';
import { MonthDays } from './MobileDates';

const pad = (n: number) => String(n).padStart(2, '0');

export function EntryDate({ label, type, value, onChange, inline = false }: {
  label: string;
  type: 'date' | 'datetime-local';
  value: string;
  onChange: (value: string) => void;
  inline?: boolean;
}) {
  const timed = type === 'datetime-local';
  const at = !value ? null : timed ? new Date(value) : fromDateKey(value);
  const summary = at?.toLocaleString(undefined, {
    month: 'short', day: 'numeric',
    ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
    ...(timed ? { hour: 'numeric', minute: '2-digit' } : {}),
  });
  return <Popover inline={inline} sheet={!inline} kind="dialog" label={label} panelClass={`entry-picker entry-calendar${inline ? ' entry-calendar-inline' : ''}`}
    trigger={(props) => <button {...props} type="button" class="entry-choice">
      <span>{label}</span><strong>{summary ?? 'Not set'}</strong><Icon name="chevronDown" size={16} />
    </button>}>
    {(close) => <EntryDatePanel label={label} timed={timed} at={at} onChange={onChange} close={close} />}
  </Popover>;
}

function EntryDatePanel({ label, timed, at, onChange, close }: {
  label: string;
  timed: boolean;
  at: Date | null;
  onChange: (value: string) => void;
  close: () => void;
}) {
  const today = startOfDay(Date.now()).getTime();
  const [day, setDay] = useState(at?.getTime() ?? today);
  const [hour, setHour] = useState(String(at ? at.getHours() % 12 || 12 : 9));
  const [minute, setMinute] = useState(pad(at?.getMinutes() ?? 0));
  const [pm, setPm] = useState(!!at && at.getHours() >= 12);
  const hours = Number(hour) % 12 + (pm ? 12 : 0);
  const valid = Number(hour) >= 1 && Number(hour) <= 12 && minute !== '' && Number(minute) < 60;
  const localTime = `${dateKey(day)}T${pad(hours)}:${pad(Number(minute))}`;
  const skipped = valid && new Date(localTime).getHours() !== hours;
  const apply = (value: string) => { onChange(value); close(); };
  return <>
    <header><h3>{label} {timed ? 'date & time' : 'date'}</h3><IconButton icon="x" label="Close" onClick={close} /></header>
    <div class="date-panel-body">
      <div class="date-presets">
        {['Today', 'Tomorrow'].map((name, index) => {
          const date = addDays(today, index).getTime();
          return <button type="button" key={name} aria-pressed={isSameDay(day, date)} onClick={() => setDay(date)}>{name}</button>;
        })}
      </div>
      <div class="date-month">
        <strong aria-live="polite">{formatMonthYear(day)}</strong>
        <IconButton label="Previous month" icon="chevronLeft" onClick={() => setDay(addMonths(day, -1).getTime())} />
        <IconButton label="Next month" icon="chevronRight" onClick={() => setDay(addMonths(day, 1).getTime())} />
      </div>
      <MonthDays day={day} weekStart={state.value.settings.weekStart} onPick={setDay} />
      {timed && <>
        <div class="date-time">
          <strong>Time</strong>
          <input aria-label="Hour" type="text" inputMode="numeric" maxLength={2} value={hour}
            onFocus={(e) => e.currentTarget.select()} onInput={(e) => setHour(e.currentTarget.value.replace(/\D/g, ''))} />
          <span>:</span>
          <input aria-label="Minute" type="text" inputMode="numeric" maxLength={2} value={minute}
            onFocus={(e) => e.currentTarget.select()} onInput={(e) => setMinute(e.currentTarget.value.replace(/\D/g, ''))}
            onBlur={() => { if (minute) setMinute(pad(Number(minute))); }} />
          <div>
            <button type="button" aria-pressed={!pm} onClick={() => setPm(false)}>AM</button>
            <button type="button" aria-pressed={pm} onClick={() => setPm(true)}>PM</button>
          </div>
        </div>
        {(!valid || skipped) && <p role="alert" class="text-danger">{skipped ? 'Choose a valid local time.' : 'Enter an hour from 1 to 12 and minutes from 00 to 59.'}</p>}
      </>}
    </div>
    <div class="entry-date-actions">
      <Button onClick={() => apply('')}>Clear</Button>
      <Button variant="primary" disabled={timed && (!valid || skipped)} onClick={() => apply(timed ? localTime : dateKey(day))}>Done</Button>
    </div>
  </>;
}
