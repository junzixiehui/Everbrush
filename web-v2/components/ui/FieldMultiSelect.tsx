import { useId, useState } from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import type { FieldOption } from './FieldSelect';

export function FieldMultiSelect({ label, name, options, defaultValue }: {
  label: string; name: string; options: FieldOption[]; defaultValue: string[];
}) {
  const id = useId();
  const [selected, setSelected] = useState(defaultValue);
  const chosen = options.filter(option => selected.includes(option.value));
  return <div className="field-select">
    <span id={id}>{label}</span>
    {chosen.map(option => <input key={option.value} type="hidden" name={name} value={option.value} />)}
    <Menu.Root>
      <Menu.Trigger className="field-select-trigger" aria-labelledby={id} disabled={!options.length}>
        <span>{chosen.length ? chosen.map(option => option.label).join('、') : '请选择（可多选）'}</span>
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" /></svg>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="field-select-menu field-multi-select-menu" sideOffset={5} collisionPadding={12}>
          {options.map(option => <Menu.CheckboxItem key={option.value} className="field-select-option"
            checked={selected.includes(option.value)} disabled={option.disabled} textValue={option.label}
            onSelect={event => event.preventDefault()}
            onCheckedChange={checked => setSelected(current => checked ? [...current, option.value] : current.filter(value => value !== option.value))}>
            <span>{option.label}{option.detail && <small>{option.detail}</small>}</span>
            <Menu.ItemIndicator asChild><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m3 8 3.5 3.5L13 5" /></svg></Menu.ItemIndicator>
          </Menu.CheckboxItem>)}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  </div>;
}
