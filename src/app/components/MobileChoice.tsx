import { useId } from 'preact/hooks';
import { MOBILE_QUERY } from '../lib/mobile';
import { Icon } from '../ui/icons';
import { IconButton, ListboxSelect, Popover, useMedia } from '../ui/primitives';
import './task-entry.css';

export function SettingsChoice<T extends string>(props: Parameters<typeof ListboxSelect<T>>[0]) {
  const mobile = useMedia(MOBILE_QUERY);
  return mobile ? <MobileChoice {...props} stacked /> : <ListboxSelect {...props} />;
}

export function MobileChoice<T extends string>({ label, value, options, disabled, onChange, stacked, hint }: {
  label: string;
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  disabled?: boolean;
  onChange: (value: T) => void;
  stacked?: boolean;
  hint?: string;
}) {
  const id = useId();
  const selected = options.find((option) => option.value === value);
  const tone = label === 'Priority' ? value : undefined;
  return <Popover sheet kind="dialog" label={label} panelClass="entry-picker"
    trigger={(props) => {
      const button = <button {...props} id={id} type="button" class="entry-choice" disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined}>
        {!stacked && <span>{label}</span>}
        <strong data-priority={tone}>{selected?.label ?? 'None'}</strong>
        <Icon name="chevronDown" size={16} />
      </button>;
      return stacked ? (
        <div class="filter-choice">
          <div>
            <label for={id}>{label}</label>
            {hint && <p id={`${id}-hint`} class="text-xs text-secondary">{hint}</p>}
          </div>
          {button}
        </div>
      ) : button;
    }}>
    {(close) => <>
      <header><h3>{label}</h3><IconButton icon="x" label="Close" onClick={close} /></header>
      {options.map((option) => {
        const active = option.value === value;
        return <button key={option.value} type="button" class="entry-option" disabled={option.disabled}
          aria-pressed={active} data-autofocus={active ? '' : undefined}
          onClick={() => { onChange(option.value); close(); }}>
          <span data-priority={tone ? option.value : undefined}>{option.label}</span>
          {active && <Icon name="check" size={18} />}
        </button>;
      })}
    </>}
  </Popover>;
}
