import {
  AircraftDefinition,
  DEFAULT_AIRCRAFT_ID,
  DEFAULT_SKIN_ID,
  getAircraftDefinition,
  getAircraftSkinImageUrl,
  listAircraftDefinitions,
  resolveAircraftSkin,
} from './aircraftCatalog';

export interface HangarCallbacks {
  onEquipLoadout: (aircraftId: string, skinId: string) => Promise<boolean> | boolean;
}

/**
 * Isolated Avionics HUD Hangar & Livery Selector.
 * Lets pilots switch between catalog airframes and military liveries with
 * zero per-frame allocations and immediate live preview.
 */
export class HangarModalController {
  private readonly modalEl: HTMLElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly airframeTabsEl: HTMLElement;
  private readonly previewImg: HTMLImageElement;
  private readonly previewNameEl: HTMLElement;
  private readonly previewCodeEl: HTMLElement;
  private readonly previewTaglineEl: HTMLElement;
  private readonly previewSkinNameEl: HTMLElement;
  private readonly previewAccentDot: HTMLElement;
  private readonly skinGridEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly equipBtn: HTMLButtonElement;

  private readonly callbacks: HangarCallbacks;
  private equippedAircraftId = DEFAULT_AIRCRAFT_ID;
  private equippedSkinId = DEFAULT_SKIN_ID;
  private selectedAircraftId = DEFAULT_AIRCRAFT_ID;
  private selectedSkinId = DEFAULT_SKIN_ID;
  private saving = false;

  constructor(callbacks: HangarCallbacks) {
    this.callbacks = callbacks;
    this.modalEl = document.getElementById('hangar-modal')!;
    this.closeBtn = document.getElementById('btn-hangar-close') as HTMLButtonElement;
    this.airframeTabsEl = document.getElementById('hangar-airframe-tabs')!;
    this.previewImg = document.getElementById('hangar-preview-img') as HTMLImageElement;
    this.previewNameEl = document.getElementById('hangar-preview-name')!;
    this.previewCodeEl = document.getElementById('hangar-preview-code')!;
    this.previewTaglineEl = document.getElementById('hangar-preview-tagline')!;
    this.previewSkinNameEl = document.getElementById('hangar-preview-skin-name')!;
    this.previewAccentDot = document.getElementById('hangar-preview-accent')!;
    this.skinGridEl = document.getElementById('hangar-skin-grid')!;
    this.statusEl = document.getElementById('hangar-status')!;
    this.equipBtn = document.getElementById('btn-hangar-equip') as HTMLButtonElement;

    this.bindEvents();
    this.render();
  }

  private bindEvents(): void {
    this.closeBtn.addEventListener('click', () => this.close());
    this.modalEl.addEventListener('click', (e) => {
      if (e.target === this.modalEl) {
        this.close();
      }
    });
    this.equipBtn.addEventListener('click', () => {
      void this.applySelectedLoadout();
    });
  }

  public isOpen(): boolean {
    return !this.modalEl.classList.contains('hidden');
  }

  public setEquippedLoadout(aircraftId: string, skinId: string): void {
    const resolved = resolveAircraftSkin(aircraftId, skinId, 'main');
    this.equippedAircraftId = resolved.aircraft.id;
    this.equippedSkinId = resolved.skin.id;
    if (!this.isOpen()) {
      this.selectedAircraftId = resolved.aircraft.id;
      this.selectedSkinId = resolved.skin.id;
    }
    this.render();
  }

  public open(): void {
    this.selectedAircraftId = this.equippedAircraftId;
    this.selectedSkinId = this.equippedSkinId;
    this.statusEl.textContent = '';
    this.render();
    this.modalEl.classList.remove('hidden');
  }

  public close(): void {
    this.modalEl.classList.add('hidden');
  }

  public toggle(): void {
    if (this.isOpen()) {
      this.close();
    } else {
      this.open();
    }
  }

  private async applySelectedLoadout(): Promise<void> {
    if (this.saving) return;
    if (
      this.selectedAircraftId === this.equippedAircraftId &&
      this.selectedSkinId === this.equippedSkinId
    ) {
      this.close();
      return;
    }

    this.saving = true;
    this.equipBtn.disabled = true;
    this.statusEl.textContent = 'SYNCING LOADOUT…';
    try {
      const ok = await this.callbacks.onEquipLoadout(
        this.selectedAircraftId,
        this.selectedSkinId
      );
      if (ok) {
        this.equippedAircraftId = this.selectedAircraftId;
        this.equippedSkinId = this.selectedSkinId;
        this.statusEl.textContent = 'LOADOUT EQUIPPED';
        this.render();
      } else {
        this.statusEl.textContent = 'FAILED TO SAVE LOADOUT';
      }
    } finally {
      this.saving = false;
      this.equipBtn.disabled = false;
    }
  }

  private renderAirframeTabs(catalog: AircraftDefinition[]): void {
    this.airframeTabsEl.textContent = '';
    for (const def of catalog) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        def.id === this.selectedAircraftId
          ? 'hangar-airframe-tab active'
          : 'hangar-airframe-tab';
      btn.dataset.aircraftId = def.id;

      const code = document.createElement('span');
      code.className = 'hangar-airframe-code';
      code.textContent = def.code;

      const name = document.createElement('span');
      name.className = 'hangar-airframe-name';
      name.textContent = def.name;

      btn.appendChild(code);
      btn.appendChild(name);

      btn.addEventListener('click', () => {
        if (this.selectedAircraftId === def.id) return;
        this.selectedAircraftId = def.id;
        this.selectedSkinId =
          def.id === this.equippedAircraftId ? this.equippedSkinId : def.defaultSkinId;
        this.statusEl.textContent = '';
        this.render();
      });

      this.airframeTabsEl.appendChild(btn);
    }
  }

  private renderSkinGrid(aircraft: AircraftDefinition): void {
    this.skinGridEl.textContent = '';
    for (const skin of aircraft.skins.values()) {
      const isSelected =
        aircraft.id === this.selectedAircraftId && skin.id === this.selectedSkinId;
      const isEquipped =
        aircraft.id === this.equippedAircraftId && skin.id === this.equippedSkinId;

      const card = document.createElement('button');
      card.type = 'button';
      card.className = isSelected ? 'hangar-skin-card active' : 'hangar-skin-card';
      card.dataset.skinId = skin.id;

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'hangar-skin-thumb';
      const img = document.createElement('img');
      img.src = getAircraftSkinImageUrl(skin);
      img.alt = skin.name;
      thumbWrap.appendChild(img);

      const meta = document.createElement('div');
      meta.className = 'hangar-skin-meta';

      const swatch = document.createElement('span');
      swatch.className = 'hangar-skin-swatch';
      swatch.style.background = skin.accentColor;

      const title = document.createElement('span');
      title.className = 'hangar-skin-name';
      title.textContent = skin.name;

      meta.appendChild(swatch);
      meta.appendChild(title);

      if (isEquipped) {
        const tag = document.createElement('span');
        tag.className = 'hangar-equipped-tag';
        tag.textContent = 'ACTIVE';
        card.appendChild(tag);
      }

      card.appendChild(thumbWrap);
      card.appendChild(meta);

      card.addEventListener('click', () => {
        this.selectedAircraftId = aircraft.id;
        this.selectedSkinId = skin.id;
        this.statusEl.textContent = '';
        this.render();
      });

      this.skinGridEl.appendChild(card);
    }
  }

  private render(): void {
    const catalog = listAircraftDefinitions();
    const aircraft = getAircraftDefinition(this.selectedAircraftId);
    const { skin } = resolveAircraftSkin(this.selectedAircraftId, this.selectedSkinId, 'main');
    this.selectedAircraftId = aircraft.id;
    this.selectedSkinId = skin.id;

    this.renderAirframeTabs(catalog);
    this.renderSkinGrid(aircraft);

    this.previewImg.src = getAircraftSkinImageUrl(skin);
    this.previewImg.alt = `${aircraft.name} — ${skin.name}`;
    this.previewNameEl.textContent = aircraft.name.toUpperCase();
    this.previewCodeEl.textContent = aircraft.code;
    this.previewTaglineEl.textContent = aircraft.tagline;
    this.previewSkinNameEl.textContent = skin.name.toUpperCase();
    this.previewAccentDot.style.background = skin.accentColor;

    const isAlreadyEquipped =
      this.selectedAircraftId === this.equippedAircraftId &&
      this.selectedSkinId === this.equippedSkinId;
    this.equipBtn.textContent = isAlreadyEquipped ? 'EQUIPPED — CLOSE' : 'EQUIP LOADOUT';
    this.equipBtn.classList.toggle('is-equipped', isAlreadyEquipped);
  }
}
