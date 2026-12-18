import { addDays, formatDate, formatWeekday, startOfDay, startOfWeek } from '../lib/dates';
import { state } from '../lib/store';
import { buttonClass, MenuItem, MenuSeparator, Popover } from '../ui/primitives';

/** Quick reschedule targets, keeping each task's time of day (see rescheduleTo). */
export function rescheduleOptions(now = Date.now()) {
  const weekStart = state.value.settings.weekStart;
  const tomorrow = startOfDay(addDays(now, 1));
  const nextWeek = startOfWeek(addDays(now, 7), weekStart);
  return [
    { label: 'Tomorrow', when: 'tomorrow', day: tomorrow, hint: formatWeekday(tomorrow.getTime()) },
    { label: 'Next week', when: 'next week', day: nextWeek, hint: `${formatWeekday(nextWeek.getTime())}, ${formatDate(nextWeek.getTime())}` },
  ];
}

export function ReschedulePicker({
  onPick,
  onCustom,
  label = 'Reschedule',
  triggerClass,
  sheet = false,
}: {
  onPick: (day: Date, when: string) => void;
  onCustom: () => void;
  label?: string;
  triggerClass?: string;
  /** Open as a bottom sheet on phones. */
  sheet?: boolean;
}) {
  return (
    <Popover
      label="Reschedule"
      width={220}
      sheet={sheet}
      trigger={(p) => (
        <button type="button" class={triggerClass ?? buttonClass('secondary', 'sm', 'font-semibold')} aria-label={label} {...p}>
          Reschedule
        </button>
      )}
    >
      {(closeMenu) => (
        <>
          {rescheduleOptions().map((o) => (
            <MenuItem
              key={o.label}
              icon="calendar"
              hint={<span class="text-xs text-mute">{o.hint}</span>}
              onSelect={() => {
                closeMenu();
                onPick(o.day, o.when);
              }}
            >
              {o.label}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem
            icon="clock"
            onSelect={() => {
              closeMenu();
              onCustom();
            }}
          >
            Pick a date…
          </MenuItem>
        </>
      )}
    </Popover>
  );
}

