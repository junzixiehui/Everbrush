import { useRef, type ReactNode, type RefObject } from 'react';
import './orca-composer.css';

// ORCA NativeChatComposer interaction adapted for the browser. The caller owns delivery and permissions.
type Props = {
  value: string;
  change: (text: string) => void;
  send: () => void;
  label: string;
  placeholder: string;
  action?: string;
  stop?: () => void;
  disabled?: boolean;
  blocked?: boolean;
  max?: number;
  id?: string;
  onFocus?: () => void;
  input?: RefObject<HTMLTextAreaElement | null>;
  controls?: ReactNode;
  context?: ReactNode;
  children?: ReactNode;
  shortcut?: (symbol: '@' | '/') => void;
};
export function OrcaComposer({
  value,
  change,
  send,
  label,
  placeholder,
  action = '发送消息',
  stop,
  disabled,
  blocked,
  max = 12000,
  id,
  onFocus,
  input,
  controls,
  context,
  children,
  shortcut,
}: Props) {
  const local = useRef<HTMLTextAreaElement>(null);
  const ready = !blocked && !disabled && !!value.trim();
  return (
    <div className="orca-input">
      {children}
      <textarea
        id={id}
        rows={2}
        aria-label={label}
        placeholder={placeholder}
        disabled={disabled}
        ref={input ?? local}
        onFocus={onFocus}
        maxLength={max}
        value={value}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (
            shortcut &&
            (e.key === '@' || e.key === '/') &&
            (!e.currentTarget.selectionStart || /\s/.test(value[e.currentTarget.selectionStart - 1]))
          ) {
            e.preventDefault();
            shortcut(e.key);
            return;
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            e.preventDefault();
            if (ready && !stop) send();
          }
        }}
      />
      <div className="orca-tools">
        {controls}
        <span className="orca-meta">{context}</span>
        <button
          type="button"
          className="orca-send"
          title={stop ? '停止回复' : action}
          aria-label={stop ? '停止回复' : action}
          disabled={stop ? blocked : !ready}
          onClick={stop || send}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            {stop ? (
              <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
            ) : (
              <path
                d="M12 20V4M5 11l7-7 7 7"
                stroke="currentColor"
                fill="none"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </svg>
        </button>
      </div>
    </div>
  );
}
