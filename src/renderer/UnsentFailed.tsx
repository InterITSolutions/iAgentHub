import type { useUnsent } from './unsent';
import './unsent.css';

/** Messages that did not go while the next one was already being written: each with its own Try again. */
export function UnsentFailed({ message, how }: { message: ReturnType<typeof useUnsent>; how: (text: string) => Promise<unknown> }) {
  if (!message.failed.length) return null;
  return (
    <div className="unsent-failed" role="status">
      {message.failed.map((t, i) => (
        <div key={i} className="unsent-one">
          <span className="truncate" title={t}>
            <b>Not sent:</b> {t}
          </span>
          <button type="button" className="btn small" disabled={!!message.sending} title={message.error || undefined} onClick={() => void message.again(t, how).catch(() => {})}>
            Try again
          </button>
          <button type="button" className="btn small ghost" onClick={() => message.drop(t)}>
            Discard
          </button>
        </div>
      ))}
    </div>
  );
}
