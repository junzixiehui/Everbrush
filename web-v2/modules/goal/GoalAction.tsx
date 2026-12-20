import type { ComponentProps } from 'react';
import { Icon } from '../../components/icons/Icon';

type Props = Omit<ComponentProps<'button'>,'children'> & { icon: string; children: string };

export function GoalAction({icon, children, ...props}: Props) {
  return <button className="goal-action" title={children} aria-label={children} {...props}>
    <Icon name={icon} />
  </button>;
}
