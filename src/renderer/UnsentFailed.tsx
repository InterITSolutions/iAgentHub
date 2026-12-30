import type { useUnsent } from './unsent';
import './unsent.css';

/** Messages that did not go while the next one was already being written: each with its own Try again. */
export function UnsentFailed({ message }: { message: ReturnType<typeof useUnsent> }) {
  if (!message.failed.length) return null;
  return (
    <div className="unsent-failed" role="status">
      {message.failed.map((f) => (
        <div key={f.id} className="unsent-one">
          <span className="truncate" title={f.text}>
            <b>Not sent{f.to ? ` to ${f.to}` : ''}:</b> {f.text}
          </span>
          <button type="button" className="btn small" disabled={!!message.sending} title={message.error || undefined} onClick={() => void message.again(f).catch(() => {})}>
            Try again
          </button>
          <button type="button" className="btn small ghost" onClick={() => message.drop(f)}>
            Discard
          </button>
        </div>
      ))}
    </div>
  );
}
