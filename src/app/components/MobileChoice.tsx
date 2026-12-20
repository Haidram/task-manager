import { useId } from 'preact/hooks';
import { Icon } from '../ui/icons';
import { IconButton, Popover } from '../ui/primitives';
import './task-entry.css';

export function MobileChoice({ label, value, options, disabled, onChange, stacked }: {
  label: string;
  value: string;
  options: { value: string; label: string; disabled?: boolean }[];
  disabled?: boolean;
  onChange: (value: string) => void;
  stacked?: boolean;
}) {
  const id = useId();
  const selected = options.find((option) => option.value === value);
  const tone = label === 'Priority' ? value : undefined;
  return <Popover sheet kind="dialog" label={label} panelClass="entry-picker"
    trigger={(props) => {
      const button = <button {...props} id={id} type="button" class="entry-choice" disabled={disabled}>
        {!stacked && <span>{label}</span>}
        <strong data-priority={tone}>{selected?.label ?? 'None'}</strong>
        <Icon name="chevronDown" size={16} />
      </button>;
      return stacked ? <div class="filter-choice"><label for={id}>{label}</label>{button}</div> : button;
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
