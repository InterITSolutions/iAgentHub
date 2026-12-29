import type { AccessRequest } from '../shared/types';
import type { Link, Handlers } from './workerLink';

type Ask = Electron.MessageBoxOptions;
type Answer = Electron.MessageBoxReturnValue;
let next = 0;

/** Only the server-access setting of Telegram and of Discord lets them send approval buttons. */
type Phone = { state(): { approvals: boolean }; askApproval(r: AccessRequest, focused: boolean): Promise<void> };

export function routeAccess(phones: Phone[],
  request: AccessRequest, focused: boolean, detached: boolean, notice: () => void) {
  if (request.id) for (const phone of phones) void phone.askApproval(request, focused);
  if (detached && (!request.id || !phones.some((phone) => phone.state().approvals))) notice();
}

/** The signed-in desktop serializes native questions and drops cancelled ones even in the queue. */
export function installQuestions(handlers: Handlers, show: (options: Ask) => Promise<Answer>) {
  const active = new Map<number, AbortController>();
  let queue: Promise<unknown> = Promise.resolve();
  handlers.set('cancel', (id: number) => active.get(id)?.abort());
  handlers.set('question', (id: number, options: Ask) => {
    const controller = new AbortController();
    active.set(id, controller);
    const ask = () => controller.signal.aborted ? undefined : show({ ...options, signal: controller.signal });
    const answer = queue.then(ask, ask).finally(() => active.delete(id));
    queue = answer.catch(() => undefined);
    return answer;
  });
}

/** A notice is never consent. Check the original request again after the user responds. */
export async function askDesktop(options: Ask, current: () => boolean, get: () => Pick<Link, 'call' | 'event'> | undefined,
  notice: () => void, timeout = 90_000): Promise<Answer> {
  const no = { response: options.cancelId ?? -1, checkboxChecked: false };
  const id = ++next;
  const until = Date.now() + timeout;
  const valid = () => current() && Date.now() < until;
  if (!get() && valid()) notice();
  while (valid() && !get()) await new Promise((resolve) => setTimeout(resolve, 300));
  const desktop = get();
  if (!desktop || !valid()) return no;
  let timer: NodeJS.Timeout | undefined;
  try {
    const expired = new Promise<undefined>((resolve) => {
      timer = setInterval(() => {
        if (!valid() || get() !== desktop) {
          desktop.event('cancel', id);
          resolve(undefined);
        }
      }, 300);
    });
    const result = await Promise.race([expired, desktop.call<Answer>('question', id, { ...options, defaultId: no.response })]);
    if (get() !== desktop || !valid() || !result || result.response !== 0 || typeof result.checkboxChecked !== 'boolean') return no;
    return result;
  } catch {
    return no;
  } finally { clearInterval(timer); }
}
