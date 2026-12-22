export type TurnAxis = -1 | 0 | 1;

/**
 * Named-action input manager for flight controls.
 * Routes both keyboard keys and on-screen pointer/touch buttons through the same actions.
 */
export class FlightInput {
  private keyLeft = false;
  private keyRight = false;
  private keySpeedUp = false;
  private keySpeedDown = false;
  private keyFire = false;
  private keyBoost = false;
  private suppressSpaceUntilRelease = false;
  private btnLeft = false;
  private btnRight = false;
  private btnFire = false;
  private btnBoost = false;

  constructor() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  public getTurnAxis(): TurnAxis {
    const left = this.keyLeft || this.btnLeft;
    const right = this.keyRight || this.btnRight;
    if (left && !right) return -1;
    if (right && !left) return 1;
    return 0;
  }

  public getThrottleAxis(): -1 | 0 | 1 {
    if (this.keySpeedUp && !this.keySpeedDown) return 1;
    if (this.keySpeedDown && !this.keySpeedUp) return -1;
    return 0;
  }

  public isFiring(): boolean {
    return this.keyFire || this.btnFire;
  }

  public isBoosting(): boolean {
    return (this.keyBoost && !this.suppressSpaceUntilRelease) || this.btnBoost;
  }

  public suppressSpaceBoostUntilRelease(): void {
    this.suppressSpaceUntilRelease = true;
  }

  public bindBoostButton(element: HTMLElement): () => void {
    const setActive = (active: boolean) => {
      this.btnBoost = active;
      element.classList.toggle('active', active);
    };

    const onPointerDown = (e: PointerEvent) => {
      e.preventDefault();
      element.setPointerCapture?.(e.pointerId);
      setActive(true);
    };
    const onPointerUp = () => setActive(false);

    element.addEventListener('pointerdown', onPointerDown);
    element.addEventListener('pointerup', onPointerUp);
    element.addEventListener('pointercancel', onPointerUp);
    element.addEventListener('lostpointercapture', onPointerUp);

    return () => {
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('pointerup', onPointerUp);
      element.removeEventListener('pointercancel', onPointerUp);
      element.removeEventListener('lostpointercapture', onPointerUp);
    };
  }

  public bindFireButton(element: HTMLElement): () => void {
    const setActive = (active: boolean) => {
      this.btnFire = active;
      element.classList.toggle('active', active);
    };

    const onPointerDown = (e: PointerEvent) => {
      e.preventDefault();
      element.setPointerCapture?.(e.pointerId);
      setActive(true);
    };
    const onPointerUp = () => setActive(false);

    element.addEventListener('pointerdown', onPointerDown);
    element.addEventListener('pointerup', onPointerUp);
    element.addEventListener('pointercancel', onPointerUp);
    element.addEventListener('lostpointercapture', onPointerUp);

    return () => {
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('pointerup', onPointerUp);
      element.removeEventListener('pointercancel', onPointerUp);
      element.removeEventListener('lostpointercapture', onPointerUp);
    };
  }

  public bindSteerButton(element: HTMLElement, direction: -1 | 1): () => void {
    const setActive = (active: boolean) => {
      if (direction === -1) this.btnLeft = active;
      else this.btnRight = active;
      element.classList.toggle('active', active);
    };

    const onPointerDown = (e: PointerEvent) => {
      e.preventDefault();
      element.setPointerCapture?.(e.pointerId);
      setActive(true);
    };
    const onPointerUp = () => setActive(false);

    element.addEventListener('pointerdown', onPointerDown);
    element.addEventListener('pointerup', onPointerUp);
    element.addEventListener('pointercancel', onPointerUp);
    element.addEventListener('lostpointercapture', onPointerUp);

    return () => {
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('pointerup', onPointerUp);
      element.removeEventListener('pointercancel', onPointerUp);
      element.removeEventListener('lostpointercapture', onPointerUp);
    };
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
      return;
    }

    const key = e.key.toLowerCase();
    if (key === 'a' || key === 'arrowleft') {
      this.keyLeft = true;
    } else if (key === 'd' || key === 'arrowright') {
      this.keyRight = true;
    } else if (key === 'w' || key === 'arrowup') {
      if (key === 'arrowup') e.preventDefault();
      this.keySpeedUp = true;
    } else if ((key === 's' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) || key === 'arrowdown') {
      if (key === 'arrowdown') e.preventDefault();
      this.keySpeedDown = true;
    } else if (key === 'f') {
      this.keyFire = true;
    } else if (key === ' ') {
      e.preventDefault();
      this.keyBoost = true;
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    const key = e.key.toLowerCase();
    if (key === 'a' || key === 'arrowleft') {
      this.keyLeft = false;
    } else if (key === 'd' || key === 'arrowright') {
      this.keyRight = false;
    } else if (key === 'w' || key === 'arrowup') {
      this.keySpeedUp = false;
    } else if (key === 's' || key === 'arrowdown') {
      this.keySpeedDown = false;
    } else if (key === 'f') {
      this.keyFire = false;
    } else if (key === ' ') {
      this.keyBoost = false;
      this.suppressSpaceUntilRelease = false;
    }
  };

  private onBlur = (): void => {
    this.keyLeft = false;
    this.keyRight = false;
    this.keySpeedUp = false;
    this.keySpeedDown = false;
    this.keyFire = false;
    this.keyBoost = false;
    this.suppressSpaceUntilRelease = false;
    this.btnLeft = false;
    this.btnRight = false;
    this.btnFire = false;
    this.btnBoost = false;
  };

  public destroy(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }
}
