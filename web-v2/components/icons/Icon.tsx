import { signalIcon } from './signal-icons';

export function Icon({ name }: { name: string }) {
  return <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: signalIcon(name) }} />;
}
