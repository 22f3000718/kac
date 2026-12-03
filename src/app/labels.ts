// Text on the stage as DOM labels (crisp type, real layout for the overlap checks). Modes call set() during a frame;
// labels not set in a frame are hidden at its end. DOM writes happen only on change.
export class Labels {
  private readonly els = new Map<string, { el: HTMLElement; text: string; x: number; y: number; cls: string; used: boolean }>();
  constructor(private readonly root: HTMLElement) {}

  begin(): void {
    for (const l of this.els.values()) l.used = false;
  }

  // (x, y): top centre of the label, CSS px within the stage.
  set(key: string, text: string, x: number, y: number, cls = ''): void {
    let l = this.els.get(key);
    if (!l) {
      const el = document.createElement('div');
      el.className = 'lbl';
      el.dataset.key = key;
      this.root.append(el);
      l = { el, text: '', x: NaN, y: NaN, cls: '', used: true };
      this.els.set(key, l);
    }
    l.used = true;
    if (l.el.hidden) l.el.hidden = false;
    if (l.text !== text) l.el.textContent = l.text = text;
    if (l.cls !== cls) l.el.className = `lbl ${(l.cls = cls)}`;
    const rx = Math.round(x), ry = Math.round(y);
    if (l.x !== rx || l.y !== ry) {
      l.el.style.left = `${(l.x = rx)}px`;
      l.el.style.top = `${(l.y = ry)}px`;
    }
  }

  end(): void {
    for (const l of this.els.values()) if (!l.used && !l.el.hidden) l.el.hidden = true;
  }
}
