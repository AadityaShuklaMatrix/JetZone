import type { AuthMeResponse, AuthUser } from './netProtocol';

export interface AuthModalCallbacks {
  onAuthenticated: (user: AuthUser, meta?: { upgraded?: boolean }) => void;
  onUnauthenticated: () => void;
  onSignedOut: () => void;
}

/**
 * Self-contained Click-to-Play welcome + Sign-In / Create Account / Google OAuth
 * modal controller. Owns all auth DOM elements and /api/auth/* requests so UI
 * changes here never touch the flight loop or map engine.
 */
export class AuthModalController {
  private readonly modal: HTMLElement;
  private readonly welcomeView: HTMLElement;
  private readonly welcomeErrorEl: HTMLElement;
  private readonly authFormView: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly descEl: HTMLElement;
  private readonly backBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly guestBtn: HTMLButtonElement;
  private readonly showSigninBtn: HTMLButtonElement;
  private readonly showRegisterBtn: HTMLButtonElement;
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
  private readonly googleLabelEl: HTMLElement | null;
  private readonly googleHintEl: HTMLElement;

  private mode: 'signin' | 'register' = 'signin';
  private upgradeMode = false;
  private googleAuthEnabled = false;
  private readonly callbacks: AuthModalCallbacks;

  constructor(callbacks: AuthModalCallbacks) {
    this.callbacks = callbacks;

    this.modal = document.getElementById('auth-modal')!;
    this.welcomeView = document.getElementById('welcome-view')!;
    this.welcomeErrorEl = document.getElementById('welcome-error')!;
    this.authFormView = document.getElementById('auth-form-view')!;
    this.titleEl = document.getElementById('auth-modal-title')!;
    this.descEl = document.getElementById('auth-modal-desc')!;
    this.backBtn = document.getElementById('btn-auth-back') as HTMLButtonElement;
    this.closeBtn = document.getElementById('btn-auth-close') as HTMLButtonElement;
    this.guestBtn = document.getElementById('btn-guest-play') as HTMLButtonElement;
    this.showSigninBtn = document.getElementById('btn-show-signin') as HTMLButtonElement;
    this.showRegisterBtn = document.getElementById('btn-show-register') as HTMLButtonElement;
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
    this.googleLabelEl = document.getElementById('google-auth-label');
    this.googleHintEl = document.getElementById('google-hint')!;

    this.bindEvents();
  }

  private bindEvents(): void {
    this.tabSignin.addEventListener('click', () => this.setMode('signin'));
    this.tabRegister.addEventListener('click', () => this.setMode('register'));

    this.showSigninBtn.addEventListener('click', () => this.showAuthForm('signin'));
    this.showRegisterBtn.addEventListener('click', () => this.showAuthForm('register'));
    this.backBtn.addEventListener('click', () => {
      if (!this.upgradeMode) {
        this.showWelcome();
      }
    });

    this.closeBtn.addEventListener('click', () => {
      if (this.upgradeMode) {
        this.hide();
      }
    });

    this.guestBtn.addEventListener('click', async () => {
      this.setWelcomeError(null);
      this.setError(null);
      this.guestBtn.disabled = true;
      this.submitBtn.disabled = true;
      try {
        const res = await fetch('/api/auth/guest', {
          method: 'POST',
          credentials: 'same-origin',
        });
        const data = (await res.json()) as Partial<AuthMeResponse> & { error?: string };
        if (!res.ok || !data.user) {
          this.setWelcomeError(data.error || 'Could not start flight. Please try again.');
          return;
        }
        this.hide();
        this.setWelcomeError(null);
        this.setError(null);
        this.callbacks.onAuthenticated(data.user);
      } catch {
        this.setWelcomeError('Unable to reach server. Please check your connection.');
      } finally {
        this.guestBtn.disabled = false;
        this.submitBtn.disabled = false;
      }
    });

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
      mode === 'signin'
        ? this.upgradeMode
          ? 'Sign In to Existing Account'
          : 'Sign In & Enter Cockpit'
        : this.upgradeMode
          ? 'Save Progress & Link Account'
          : 'Create Account & Play';
    if (this.googleLabelEl) {
      this.googleLabelEl.textContent =
        mode === 'signin' ? 'Sign in with Google' : 'Sign up with Google';
    }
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

  private setWelcomeError(message: string | null): void {
    if (!message) {
      this.welcomeErrorEl.textContent = '';
      this.welcomeErrorEl.classList.add('hidden');
    } else {
      this.welcomeErrorEl.textContent = message;
      this.welcomeErrorEl.classList.remove('hidden');
    }
  }

  showWelcome(): void {
    this.upgradeMode = false;
    this.welcomeView.classList.remove('hidden');
    this.authFormView.classList.add('hidden');
    this.setWelcomeError(null);
    this.setError(null);
    this.modal.classList.remove('hidden');
  }

  showAuthForm(mode: 'signin' | 'register' = 'signin'): void {
    this.upgradeMode = false;
    this.welcomeView.classList.add('hidden');
    this.authFormView.classList.remove('hidden');
    this.titleEl.textContent = 'JETZONE PILOT ACCESS';
    this.descEl.textContent =
      'Sign in or create an account to save your fleet and choose your exact home base anywhere on Earth.';
    this.backBtn.classList.remove('hidden');
    this.closeBtn.classList.add('hidden');
    this.setMode(mode);
    this.modal.classList.remove('hidden');
  }

  show(): void {
    this.showWelcome();
  }

  showUpgrade(): void {
    this.upgradeMode = true;
    this.welcomeView.classList.add('hidden');
    this.authFormView.classList.remove('hidden');
    this.titleEl.textContent = 'SAVE YOUR PROGRESS';
    this.descEl.textContent =
      'Create an account or continue with Google to save your fleet and unlock custom GPS or map-pick home base placement.';
    this.backBtn.classList.add('hidden');
    this.closeBtn.classList.remove('hidden');
    this.setMode('register');
    this.modal.classList.remove('hidden');
  }

  hide(): void {
    this.upgradeMode = false;
    this.modal.classList.add('hidden');
  }

  async signOut(): Promise<void> {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } catch {
      // Ignore network error on logout; clear client state regardless
    }
    this.showWelcome();
    this.callbacks.onSignedOut();
  }

  async bootstrap(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const authError = params.get('authError');
    const upgraded = params.get('upgraded') === '1';
    if (authError || upgraded) {
      window.history.replaceState({}, '', window.location.pathname);
    }

    try {
      const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
      const data = (await res.json()) as AuthMeResponse;
      this.googleAuthEnabled = Boolean(data.googleEnabled);
      if (data.authenticated && data.user) {
        this.hide();
        this.setError(null);
        this.callbacks.onAuthenticated(data.user, { upgraded });
      } else {
        if (authError) {
          this.showAuthForm('signin');
          this.setError(`Google Sign-In failed (${authError.replace(/_/g, ' ')}). Please try again.`);
        } else {
          this.showWelcome();
        }
        this.callbacks.onUnauthenticated();
      }
    } catch {
      this.showWelcome();
      this.setWelcomeError('Connecting to server… refresh if this persists.');
    }
  }
}
