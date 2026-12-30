import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnError,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';

type ViewName = 'password' | 'passkey' | 'register' | 'ip';

/** True when the hostname is a bare IPv4 or IPv6 address (browsers refuse passkeys on IP addresses). */
export function isIpHost(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, '').trim();
  if (!bare) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare)) return true;
  if (bare.includes(':')) return true;
  return false;
}

/** True when the address can hold a passkey: https on a domain name, or http://localhost. */
export function isPasskeyOrigin(loc: Pick<Location, 'protocol' | 'hostname'>): { ok: true } | { ok: false; reason: 'ip' | 'http' } {
  if (isIpHost(loc.hostname)) return { ok: false, reason: 'ip' };
  if (loc.protocol === 'https:') return { ok: true };
  if (loc.protocol === 'http:' && loc.hostname === 'localhost') return { ok: true };
  return { ok: false, reason: 'http' };
}

/** Suggests a short, editable default name for the first passkey based on the browser's OS. */
export function suggestDeviceName(ua = navigator.userAgent): string {
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android device';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'Windows PC';
  if (/Linux/i.test(ua)) return 'Linux PC';
  return 'This device';
}

/** Translates WebAuthn / DOM errors into plain English. */
export function describePasskeyError(err: unknown): string {
  const code = err instanceof WebAuthnError ? err.code : '';
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || code === 'ERROR_CEREMONY_ABORTED') {
    return 'The passkey prompt was cancelled or timed out. Click the button below to try again.';
  }
  if (name === 'InvalidStateError' || code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') {
    return 'This device already has a passkey registered for this account.';
  }
  if (name === 'SecurityError') {
    return 'Your browser refused the passkey at this address. Open the exact https domain set up on the server, or http://localhost through an SSH tunnel.';
  }
  if (name === 'NotSupportedError') {
    return 'This browser or device does not support passkeys with user verification (fingerprint, face or PIN).';
  }
  if (name === 'AbortError') {
    return 'The passkey check was interrupted. Click the button below to try again.';
  }
  if (err instanceof Error && err.message) return err.message;
  return 'The passkey step did not complete. Please try again.';
}

interface ApiError extends Error {
  status?: number;
  retryAfter?: number;
}

async function postJson<T>(url: string, body: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok) {
    const err: ApiError = new Error(
      typeof data.error === 'string' && data.error
        ? data.error
        : res.status === 429
          ? 'Too many attempts. Please wait a moment and try again.'
          : res.status === 401
            ? 'Wrong user name or password, or your session expired.'
            : `Sign-in failed (${res.status}).`,
    );
    err.status = res.status;
    if (typeof data.retryAfter === 'number' && data.retryAfter > 0) err.retryAfter = data.retryAfter;
    throw err;
  }
  return data as T;
}

function init() {
  const errorBox = document.getElementById('error') as HTMLDivElement;
  const statusBox = document.getElementById('status') as HTMLDivElement;
  const views: Record<ViewName, HTMLElement> = {
    password: document.getElementById('view-password')!,
    passkey: document.getElementById('view-passkey')!,
    register: document.getElementById('view-register')!,
    ip: document.getElementById('view-ip')!,
  };
  const titles: Record<ViewName, HTMLElement> = {
    password: document.getElementById('page-title')!,
    passkey: document.getElementById('pk-title')!,
    register: document.getElementById('reg-title')!,
    ip: document.getElementById('ip-title')!,
  };

  const pwForm = document.getElementById('pw-form') as HTMLFormElement;
  const userInput = document.getElementById('user') as HTMLInputElement;
  const pwInput = document.getElementById('password') as HTMLInputElement;
  const togglePw = document.getElementById('toggle-pw') as HTMLButtonElement;
  const pwSubmit = document.getElementById('pw-submit') as HTMLButtonElement;

  const pkBtn = document.getElementById('pk-btn') as HTMLButtonElement;
  const pkBack = document.getElementById('pk-back') as HTMLButtonElement;

  const regForm = document.getElementById('reg-form') as HTMLFormElement;
  const keyNameInput = document.getElementById('key-name') as HTMLInputElement;
  const regSubmit = document.getElementById('reg-submit') as HTMLButtonElement;
  const regBack = document.getElementById('reg-back') as HTMLButtonElement;

  const ipReason = document.getElementById('ip-reason') as HTMLDivElement;

  let authOptions: PublicKeyCredentialRequestOptionsJSON | null = null;
  let regOptions: PublicKeyCredentialCreationOptionsJSON | null = null;
  let waitTimer: ReturnType<typeof setInterval> | undefined;
  let busy = false;

  const clearWait = () => {
    clearInterval(waitTimer);
    waitTimer = undefined;
  };

  const setError = (msg: string, retryAfter?: number) => {
    clearWait();
    if (!msg) {
      errorBox.hidden = true;
      errorBox.textContent = '';
      return;
    }
    statusBox.hidden = true;
    statusBox.textContent = '';
    errorBox.hidden = false;
    if (retryAfter && retryAfter > 0) {
      let left = Math.ceil(retryAfter);
      const render = () => {
        errorBox.textContent = left > 0 ? `${msg} (${left} s)` : 'You can try again now.';
        pwSubmit.disabled = left > 0 || busy;
      };
      render();
      waitTimer = setInterval(() => {
        left--;
        if (left <= 0) {
          clearWait();
          pwSubmit.disabled = busy;
          errorBox.textContent = 'You can try again now.';
          return;
        }
        render();
      }, 1000);
    } else {
      errorBox.textContent = msg;
    }
  };

  const setStatus = (msg: string) => {
    if (!msg) {
      statusBox.hidden = true;
      statusBox.textContent = '';
      return;
    }
    statusBox.hidden = false;
    statusBox.textContent = msg;
  };

  const showView = (name: ViewName, focusInput?: HTMLElement) => {
    for (const [k, el] of Object.entries(views) as [ViewName, HTMLElement][]) {
      el.hidden = k !== name;
    }
    (focusInput ?? titles[name]).focus();
  };

  const resetToPassword = () => {
    authOptions = null;
    regOptions = null;
    pwInput.value = '';
    setError('');
    setStatus('');
    showView('password', userInput);
  };

  togglePw.addEventListener('click', () => {
    const showing = pwInput.type === 'text';
    pwInput.type = showing ? 'password' : 'text';
    togglePw.textContent = showing ? 'Show' : 'Hide';
    togglePw.setAttribute('aria-pressed', String(!showing));
    togglePw.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    pwInput.focus();
  });

  const runPasskey = async () => {
    if (!authOptions || busy) return;
    busy = true;
    pkBtn.disabled = true;
    pkBack.disabled = true;
    setError('');
    setStatus('Waiting for your passkey…');
    try {
      const response = await startAuthentication({ optionsJSON: authOptions });
      setStatus('Checking your passkey…');
      await postJson<{ ok: boolean }>('/auth/passkey', { response });
      setStatus('Signed in. Opening iAgentHub…');
      location.replace('/');
    } catch (e) {
      setStatus('');
      const err = e as ApiError;
      if (err.status === 401) {
        authOptions = null;
        showView('password', userInput);
        setError(err.message || 'Your sign-in step expired. Enter your password again.');
      } else {
        setError(describePasskeyError(e));
        pkBtn.focus();
      }
    } finally {
      busy = false;
      pkBtn.disabled = false;
      pkBack.disabled = false;
    }
  };

  pwForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    const user = userInput.value.trim();
    const password = pwInput.value;
    if (!user) {
      setError('Enter your user name.');
      userInput.focus();
      return;
    }
    if (!password) {
      setError('Enter your password.');
      pwInput.focus();
      return;
    }
    busy = true;
    pwSubmit.disabled = true;
    pwForm.setAttribute('aria-busy', 'true');
    setError('');
    setStatus('Checking your password…');
    let autoPasskey = false;
    try {
      const res = await postJson<{ next: 'register' | 'passkey'; options: unknown }>('/auth/password', { user, password });
      pwInput.value = '';
      setStatus('');
      if (res.next === 'register') {
        regOptions = res.options as PublicKeyCredentialCreationOptionsJSON;
        if (!keyNameInput.value.trim()) keyNameInput.value = suggestDeviceName();
        showView('register', keyNameInput);
      } else {
        authOptions = res.options as PublicKeyCredentialRequestOptionsJSON;
        showView('passkey', pkBtn);
        autoPasskey = true;
      }
    } catch (err) {
      setStatus('');
      const apiErr = err as ApiError;
      setError(apiErr.message || 'Sign-in failed.', apiErr.retryAfter);
      pwInput.select();
    } finally {
      busy = false;
      if (!waitTimer) pwSubmit.disabled = false;
      pwForm.removeAttribute('aria-busy');
    }
    if (autoPasskey) void runPasskey();
  });

  pkBtn.addEventListener('click', () => void runPasskey());
  pkBack.addEventListener('click', resetToPassword);
  regBack.addEventListener('click', resetToPassword);

  regForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!regOptions || busy) return;
    const name = keyNameInput.value.trim();
    if (!name) {
      setError('Give this passkey a name, for example the name of this device.');
      keyNameInput.focus();
      return;
    }
    busy = true;
    regSubmit.disabled = true;
    regBack.disabled = true;
    setError('');
    setStatus('Follow your browser or device prompt to create the passkey…');
    try {
      const response = await startRegistration({ optionsJSON: regOptions });
      setStatus('Saving your passkey…');
      await postJson<{ ok: boolean }>('/auth/register', { response, name });
      setStatus('Passkey added. Opening iAgentHub…');
      location.replace('/');
    } catch (err) {
      setStatus('');
      const apiErr = err as ApiError;
      if (apiErr.status === 401 || apiErr.status === 403) {
        regOptions = null;
        showView('password', userInput);
        setError(apiErr.message || 'The sign-in step expired. Enter your password again.');
      } else {
        setError(describePasskeyError(err));
        regSubmit.focus();
      }
    } finally {
      busy = false;
      regSubmit.disabled = false;
      regBack.disabled = false;
    }
  });

  // Check whether this address can use passkeys at all.
  const params = new URLSearchParams(location.search);
  const originCheck = isPasskeyOrigin(location);
  if (params.get('why') === 'ip' || !originCheck.ok) {
    if (!originCheck.ok && originCheck.reason === 'http') {
      ipReason.textContent =
        'Signing in requires a passkey. Browsers only allow passkeys over https, or at http://localhost through an SSH tunnel.';
    }
    showView('ip');
    return;
  }

  if (!browserSupportsWebAuthn()) {
    setError('This browser does not support passkeys. Open iAgentHub in a modern browser over https (or http://localhost).');
    pwSubmit.disabled = true;
    return;
  }

  // If already signed in, go straight to the app.
  void fetch('/auth/state', { credentials: 'same-origin', cache: 'no-store' })
    .then((r) => (r.ok ? (r.json() as Promise<{ stage?: string }>) : null))
    .then((st) => {
      if (st?.stage === 'in') location.replace('/');
    })
    .catch(() => {
      /* ignore network check error on initial paint */
    });

  userInput.focus();
}

if (typeof document !== 'undefined' && document.getElementById('pw-form')) {
  init();
}
