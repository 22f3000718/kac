import type { Progress } from '../inverse/search';
import type { WeylEstimates } from '../inverse/heatTrace';
import { FIT_RESIDUAL, VERDICT_NOTE, VERDICT_TEXT, type Conclusion, type Fitted, type SearchRun } from './investigate';

// Side panel of the investigator, in two layers. The plain layer: short sentences, each search or candidate with a
// match meter. The math layer (class "m", shown by the app's "Show the math" switch; always shown on the dev page):
// estimates with uncertainties, residuals, thresholds, iteration counts. The verdict uses fixed wording in both.

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const sci = (x: number) => (x === 0 ? '0' : x.toExponential(1).replace(/e([+-])(\d+)$/, (_, s: string, d: string) => `e${s === '-' ? '−' : ''}${d}`));
const fitText = (f: Fitted) => `residual over 20 modes ${sci(f.residual20)}: ${f.fits ? 'fits' : 'does not fit'} (threshold ${sci(FIT_RESIDUAL)})`;
const about = (x: number) => (x >= 10 ? x.toFixed(0) : x.toPrecision(2));
const plainName = (id: string) => (/^S\d+$/.test(id) ? `Search ${id.slice(1)}` : id.charAt(0).toUpperCase() + id.slice(1));

// Meter position: residual 1 at the left, 1e-5 at the right, log scale; the fit threshold 1e-3 at 60%.
const DECADES = 5;
export const meterPos = (r: number) => Math.min(1, Math.max(0, Math.log10(1 / Math.max(r, 1e-12)) / DECADES));

export class InvestigatorPanel {
  private readonly body: HTMLElement;
  private readonly head: HTMLElement;
  private readonly truthCells: HTMLElement[] = [];
  private readonly rows = new Map<string, HTMLElement>();
  private plainEstimate: HTMLElement | null = null;

  constructor(root: HTMLElement) {
    this.head = el('div', 'inv-head');
    this.body = el('div', 'inv-body');
    root.append(this.head, this.body);
  }

  title(text: string): void {
    this.head.textContent = text;
  }

  reset(title: string, intro: string, plain?: string): void {
    this.head.textContent = title;
    this.body.replaceChildren(...(plain ? [el('p', 'lead', plain)] : []), el('p', plain ? 'dim m' : 'dim', intro));
    this.truthCells.length = 0;
    this.rows.clear();
    this.plainEstimate = null;
  }

  estimates(w: WeylEstimates): void {
    this.plainEstimate = el('p', 'inv-plain', `From the sound alone: area about ${about(w.area.value)}, perimeter about ${about(w.perimeter.value)}.`);
    const t = el('table', 'inv-est');
    const hr = el('tr');
    for (const h of ['from the spectrum', 'estimate', 'true']) hr.append(el('th', '', h));
    t.append(hr);
    const row = (name: string, e: { value: number; uncertainty: number }, digits: number) => {
      const r = el('tr');
      const truth = el('td', 'dim', 'after reveal');
      this.truthCells.push(truth);
      r.append(el('td', '', name), el('td', '', `${e.value.toFixed(digits)} ± ${e.uncertainty.toFixed(digits)}`), truth);
      t.append(r);
    };
    row('area A', w.area, 3);
    row('perimeter L', w.perimeter, 2);
    row('L²/(4πA)', w.isoperimetric, 3);
    const math = el('div', 'm');
    math.append(el('div', 'inv-sec', `Heat trace over the first ${w.modes} eigenvalues`), t);
    this.body.append(this.plainEstimate, math);
  }

  truth(area: number, perimeter: number): void {
    const v = [area.toFixed(3), perimeter.toFixed(2), ((perimeter * perimeter) / (4 * Math.PI * area)).toFixed(3)];
    this.truthCells.forEach((c, i) => {
      c.textContent = v[i];
      c.className = 'truth';
    });
    this.plainEstimate?.append(el('span', 'truth', ` True: area ${about(area)}, perimeter ${about(perimeter)}.`));
  }

  section(title: string): void {
    this.body.append(el('div', 'inv-sec', title));
  }

  private card(id: string, color?: string): HTMLElement {
    const card = el('div', 'inv-card');
    const row = el('div', 'inv-row');
    const title = el('div', 'inv-title');
    if (color) {
      const sw = el('span', 'swatch');
      sw.style.background = color;
      title.append(sw);
    }
    title.append(plainName(id));
    row.append(title, el('div', 'inv-state', 'searching…'));
    const caption = el('div', 'meter-caption', 'how close the sound is');
    const meter = el('div', 'meter');
    const tick = el('div', 'tick');
    tick.style.left = `${100 * meterPos(FIT_RESIDUAL)}%`;
    meter.append(el('div', 'fill'), tick);
    card.append(row, meter, caption, el('div', 'inv-status m'));
    this.rows.set(id, card);
    this.body.append(card);
    return card;
  }

  private setMeter(card: HTMLElement, residual: number, state: string | null, match: boolean | null): void {
    (card.querySelector('.fill') as HTMLElement).style.width = `${100 * meterPos(residual)}%`;
    card.querySelector('.meter')!.classList.toggle('match', match === true);
    if (state !== null) {
      const s = card.querySelector('.inv-state')!;
      s.textContent = state;
      s.className = `inv-state${match ? ' match' : ''}`;
    }
  }

  searchStart(id: string, start: string, color?: string): void {
    const card = this.card(id, color);
    card.querySelector('.inv-status')!.textContent = `start: ${start}`;
  }

  searchProgress(id: string, p: Progress): void {
    const card = this.rows.get(id);
    if (!card) return;
    this.setMeter(card, p.rms, null, null);
    card.querySelector('.inv-status')!.textContent = `${p.phase} mesh, iteration ${p.iter}, residual ${sci(p.rms)}`;
  }

  searchDone(run: SearchRun): void {
    const card = this.rows.get(run.id);
    if (!card) return;
    this.setMeter(card, run.residual20, run.fits ? 'close match' : 'not close enough', run.fits);
    card.querySelector('.inv-status')!.textContent = `${fitText(run)}; ${run.iterations} iterations, ${(run.ms / 1000).toFixed(1)} s; start: ${run.start}`;
  }

  candidate(f: Fitted): void {
    const card = this.rows.get(f.id) ?? this.card(f.id);
    this.setMeter(card, f.residual20, f.fits ? 'Fits (within mesh error)' : 'Does not fit', f.fits);
    card.querySelector('.inv-status')!.textContent = fitText(f);
  }

  // A card waiting for its result (candidates are listed before they are scored).
  pending(id: string): void {
    if (!this.rows.has(id)) this.card(id).querySelector('.inv-state')!.textContent = 'checking…';
  }

  mark(id: string, text: string): void {
    this.rows.get(id)?.append(el('div', 'truth', text));
  }

  conclusion(c: Conclusion): void {
    const box = el('div', `inv-verdict ${c.verdict}`);
    box.append(el('div', 'inv-verdict-text', VERDICT_TEXT[c.verdict]), el('p', '', VERDICT_NOTE[c.verdict]));
    if (c.pairs.length) {
      const ul = el('ul', 'm');
      for (const p of c.pairs) ul.append(el('li', '', `${plainName(p.a)} vs ${plainName(p.b)}: outlines differ by ${(100 * p.shapeDistance).toFixed(1)}% of their area (best alignment), spectra by ${sci(p.spectralDistance)} rms`));
      box.append(ul);
    }
    this.body.append(box);
    box.scrollIntoView({ block: 'nearest' });
  }
}
