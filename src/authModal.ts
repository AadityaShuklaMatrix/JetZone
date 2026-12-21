import type { AuthMeResponse, AuthUser } from './netProtocol';

export interface AuthModalCallbacks {
  onAuthenticated: (user: AuthUser) => void;
  onUnauthenticated: () => void;
  onSignedOut: () => void;
}

/**
 * Self-contained Sign-In / Create Account / Google OAuth modal controller.
 * Owns all auth form DOM elements and /api/auth/* network requests so UI
 * changes here never touch the flight loop or map engine.
 */
export class AuthModalController {
  private readonly modal: HTMLElement;
  private readonly tabSignin: HTMLButtonElement;
  private readonly tabRegister: HTMLButtonElement;
  private readonly form: HTMLFormElement;
  private readonly callsignWrap: HTMLElement;
  private readonly callsignInput: HTMLInputElement;
  private readonly emailInput: HTMLInputElement;
  private readonly passwordInput: HTMLInputElement;
  private readonly errorEl: HTMLElement;
  private readonly submitBtn: HTMLButtonElement;
  private readonly googleBtn: HTMLButtonElement;
  private readonly googleHintEl: HTMLElement;

  private mode: 'signin' | 'register' = 'signin';
  private googleAuthEnabled = false;
  private readonly callbacks: AuthModalCallbacks;

  constructor(callbacks: AuthModalCallbacks) {
    this.callbacks = callbacks;

    this.modal = document.getElementById('auth-modal')!;
    this.tabSignin = document.getElementById('tab-signin') as HTMLButtonElement;
    this.tabRegister = document.getElementById('tab-register') as HTMLButtonElement;
    this.form = document.getElementById('auth-form') as HTMLFormElement;
    this.callsignWrap = document.getElementById('auth-callsign-wrap')!;
    this.callsignInput = document.getElementById('auth-callsign') as HTMLInputElement;
    this.emailInput = document.getElementById('auth-email') as HTMLInputElement;
    this.passwordInput = document.getElementById('auth-password') as HTMLInputElement;
    this.errorEl = document.getElementById('auth-error')!;
    this.submitBtn = document.getElementById('btn-auth-submit') as HTMLButtonElement;
    this.googleBtn = document.getElementById('btn-google-auth') as HTMLButtonElement;
    this.googleHintEl = document.getElementById('google-hint')!;

    this.bindEvents();
  }

  private bindEvents(): void {
    this.tabSignin.addEventListener('click', () => this.setMode('signin'));
    this.tabRegister.addEventListener('click', () => this.setMode('register'));

    this.form.addEventListener('submit', async (e) => {
      e.preventDefault();
      this.setError(null);
      this.submitBtn.disabled = true;

      const endpoint = this.mode === 'signin' ? '/api/auth/login' : '/api/auth/register';
      const body =
        this.mode === 'signin'
          ? { email: this.emailInput.value.trim(), password: this.passwordInput.value }
          : {
              email: this.emailInput.value.trim(),
              password: this.passwordInput.value,
              callsign: this.callsignInput.value.trim(),
            };

      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = (await res.json()) as Partial<AuthMeResponse> & { error?: string };
        if (!res.ok || !data.user) {
          this.setError(data.error || 'Authentication failed. Please try again.');
          return;
        }
        this.passwordInput.value = '';
        this.hide();
        this.setError(null);
        this.callbacks.onAuthenticated(data.user);
      } catch {
        this.setError('Unable to reach server. Please check your connection.');
      } finally {
        this.submitBtn.disabled = false;
      }
    });

    this.googleBtn.addEventListener('click', () => {
      if (!this.googleAuthEnabled) {
        this.googleHintEl.textContent =
          'Gmail Sign-In requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server (or Cloudflare Worker secrets). Use email & password above to play right away.';
        this.googleHintEl.classList.remove('hidden');
        return;
      }
      window.location.href = '/api/auth/google';
    });
  }

  setMode(mode: 'signin' | 'register'): void {
    this.mode = mode;
    this.tabSignin.classList.toggle('active', mode === 'signin');
    this.tabSignin.setAttribute('aria-selected', String(mode === 'signin'));
    this.tabRegister.classList.toggle('active', mode === 'register');
    this.tabRegister.setAttribute('aria-selected', String(mode === 'register'));
    this.callsignWrap.classList.toggle('hidden', mode === 'signin');
    this.passwordInput.autocomplete = mode === 'signin' ? 'current-password' : 'new-password';
    this.submitBtn.textContent =
      mode === 'signin' ? 'Sign In & Enter Cockpit' : 'Create Account & Play';
    this.setError(null);
  }

  setError(message: string | null): void {
    if (!message) {
      this.errorEl.textContent = '';
      this.errorEl.classList.add('hidden');
    } else {
      this.errorEl.textContent = message;
      this.errorEl.classList.remove('hidden');
    }
  }

  show(): void {
    this.modal.classList.remove('hidden');
  }

  hide(): void {
    this.modal.classList.add('hidden');
  }

  async signOut(): Promise<void> {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } catch {
      // Ignore network error on logout; clear client state regardless
    }
    this.show();
    this.callbacks.onSignedOut();
  }

  async bootstrap(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const authError = params.get('authError');
    if (authError) {
      this.setError(`Google Sign-In failed (${authError.replace(/_/g, ' ')}). Please try again.`);
      window.history.replaceState({}, '', window.location.pathname);
    }

    try {
      const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
      const data = (await res.json()) as AuthMeResponse;
      this.googleAuthEnabled = Boolean(data.googleEnabled);
      if (data.authenticated && data.user) {
        this.hide();
        this.setError(null);
        this.callbacks.onAuthenticated(data.user);
      } else {
        this.show();
        this.callbacks.onUnauthenticated();
      }
    } catch {
      this.show();
      this.setError('Connecting to server… refresh if this persists.');
    }
  }
}
