export type TurnAxis = -1 | 0 | 1;

/**
 * Named-action input manager for flight controls.
 * Routes both keyboard keys and on-screen pointer/touch buttons through the same actions.
 */
export class FlightInput {
  private keyLeft = false;
  private keyRight = false;
  private btnLeft = false;
  private btnRight = false;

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
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    const key = e.key.toLowerCase();
    if (key === 'a' || key === 'arrowleft') {
      this.keyLeft = true;
    } else if (key === 'd' || key === 'arrowright') {
      this.keyRight = true;
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    const key = e.key.toLowerCase();
    if (key === 'a' || key === 'arrowleft') {
      this.keyLeft = false;
    } else if (key === 'd' || key === 'arrowright') {
      this.keyRight = false;
    }
  };

  private onBlur = (): void => {
    this.keyLeft = false;
    this.keyRight = false;
    this.btnLeft = false;
    this.btnRight = false;
  };

  public destroy(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }
}
