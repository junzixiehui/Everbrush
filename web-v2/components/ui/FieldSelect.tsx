import { useId, useRef, useState } from 'react';
import * as Select from '@radix-ui/react-select';

export type FieldOption<Value extends string = string> = { value: Value; label: string; detail?: string; disabled?: boolean };

export function FieldSelect<Value extends string>({ label, value, defaultValue, onChange, options, placeholder, disabled, name, required, autoFocus, compact, active }: {
  label: string;
  value?: Value | '';
  defaultValue?: Value | '';
  onChange?: (value: Value) => void;
  options: FieldOption<Value>[];
  placeholder?: string;
  disabled?: boolean;
  name?: string;
  required?: boolean;
  autoFocus?: boolean;
  compact?: boolean;
  active?: boolean;
}) {
  const labelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [invalid, setInvalid] = useState(false);
  const [internal, setInternal] = useState(defaultValue ?? (placeholder ? '' : options.find(option => !option.disabled)?.value ?? ''));
  const selected = value ?? internal;
  const hasEmptyOption = options.some(option => option.value === '');
  const optionValue = (entry: string) => hasEmptyOption ? 'option:' + entry : entry;
  const missing = invalid && !selected;
  return <div className={compact ? 'field-select field-select-compact' : 'field-select'} onInvalid={event => {
    event.preventDefault();
    setInvalid(true);
    trigger.current?.focus();
  }}>
    {!compact && <span id={labelId}>{label}</span>}
    {name && hasEmptyOption && <input type="hidden" name={name} value={selected} disabled={disabled} />}
    <Select.Root name={hasEmptyOption ? undefined : name} required={required} value={optionValue(selected)} onValueChange={entry => {
      const next = (hasEmptyOption ? entry.slice(7) : entry) as Value;
      setInternal(next);
      setInvalid(false);
      onChange?.(next);
    }} disabled={disabled}>
      <Select.Trigger ref={trigger} className="field-select-trigger" aria-labelledby={compact ? undefined : labelId}
        data-filter-active={active || undefined}
        aria-label={compact ? label : undefined} aria-invalid={missing || undefined}
        aria-describedby={missing ? labelId + '-error' : undefined} autoFocus={autoFocus}>
        <Select.Value placeholder={placeholder} />
        <Select.Icon asChild><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" /></svg></Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content className="field-select-menu" position="popper" sideOffset={5} collisionPadding={12}>
          <Select.Viewport>
            {options.map(option => <Select.Item className="field-select-option" key={option.value} value={optionValue(option.value)} disabled={option.disabled}>
              <div><Select.ItemText>{option.label}</Select.ItemText>
                {option.detail && <small>{option.detail}</small>}</div>
              <Select.ItemIndicator asChild>
                <svg aria-hidden="true" viewBox="0 0 16 16"><path d="m3 8 3.5 3.5L13 5" /></svg>
              </Select.ItemIndicator>
            </Select.Item>)}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
    {missing && <small id={labelId + '-error'} role="alert">请选择{label}。</small>}
  </div>;
}
