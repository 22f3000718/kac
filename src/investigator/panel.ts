import type { Progress } from '../inverse/search';
import type { WeylEstimates } from '../inverse/heatTrace';
import { FIT_RESIDUAL, VERDICT_NOTE, VERDICT_TEXT, type Conclusion, type Fitted, type SearchRun } from './investigate';

// Side panel of the investigator: estimates from the spectrum (true values after Reveal), each search or candidate
// with its residual, and the verdict in fixed wording.

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const sci = (x: number) => (x === 0 ? '0' : x.toExponential(1));
const fitText = (f: Fitted) => `residual over 20 modes ${sci(f.residual20)}: ${f.fits ? 'fits' : 'does not fit'} (threshold ${sci(FIT_RESIDUAL)})`;

export class InvestigatorPanel {
  private readonly body: HTMLElement;
  private readonly head: HTMLElement;
  private readonly truthCells: HTMLElement[] = [];
  private readonly rows = new Map<string, HTMLElement>();

  constructor(root: HTMLElement) {
    this.head = el('div', 'inv-head');
    this.body = el('div', 'inv-body');
    root.replaceChildren(this.head, this.body);
  }

  reset(title: string, intro: string): void {
    this.head.textContent = title;
    this.body.replaceChildren(el('p', 'dim', intro));
    this.truthCells.length = 0;
    this.rows.clear();
  }

  estimates(w: WeylEstimates): void {
    const t = el('table', 'inv-est');
    const hr = el('tr');
    for (const h of ['from the spectrum', 'estimate', 'true']) hr.append(el('th', '', h));
    t.append(hr);
    const row = (name: string, e: { value: number; uncertainty: number }, digits: number) => {
      const r = el('tr');
      const truth = el('td', 'dim', 'after reveal');
      this.truthCells.push(truth);
      r.append(el('td', '', name), el('td', '', `${e.value.toFixed(digits)} +- ${e.uncertainty.toFixed(digits)}`), truth);
      t.append(r);
    };
    row('area', w.area, 3);
    row('perimeter', w.perimeter, 2);
    row('L^2 / (4 pi A)', w.isoperimetric, 3);
    this.body.append(el('div', 'inv-sec', `Heat trace over the first ${w.modes} eigenvalues`), t);
  }

  truth(area: number, perimeter: number): void {
    const v = [area.toFixed(3), perimeter.toFixed(2), ((perimeter * perimeter) / (4 * Math.PI * area)).toFixed(3)];
    this.truthCells.forEach((c, i) => {
      c.textContent = v[i];
      c.className = 'truth';
    });
  }

  section(title: string): void {
    this.body.append(el('div', 'inv-sec', title));
  }

  searchStart(id: string, start: string, color?: string): void {
    const card = el('div', 'inv-card');
    const title = el('div', 'inv-title');
    if (color) {
      const sw = el('span', 'swatch');
      sw.style.background = color;
      title.append(sw);
    }
    title.append(`${id}: ${start}`);
    card.append(title, el('div', 'inv-status dim', 'running...'));
    this.rows.set(id, card);
    this.body.append(card);
  }

  searchProgress(id: string, p: Progress): void {
    const s = this.rows.get(id)?.querySelector('.inv-status');
    if (s) s.textContent = `${p.phase} mesh, iteration ${p.iter}, residual ${sci(p.rms)}`;
  }

  searchDone(run: SearchRun): void {
    const card = this.rows.get(run.id);
    const s = card?.querySelector('.inv-status');
    if (!card || !s) return;
    s.className = `inv-status ${run.fits ? 'ok' : 'no'}`;
    s.textContent = `${fitText(run)}; ${run.iterations} iterations, ${(run.ms / 1000).toFixed(1)} s`;
  }

  candidate(f: Fitted): void {
    const card = el('div', 'inv-card');
    card.append(el('div', 'inv-title', f.id), el('div', `inv-status ${f.fits ? 'ok' : 'no'}`, fitText(f)));
    this.rows.set(f.id, card);
    this.body.append(card);
  }

  mark(id: string, text: string): void {
    this.rows.get(id)?.append(el('div', 'truth', text));
  }

  conclusion(c: Conclusion): void {
    const box = el('div', `inv-verdict ${c.verdict}`);
    box.append(el('div', 'inv-verdict-text', VERDICT_TEXT[c.verdict]), el('p', '', VERDICT_NOTE[c.verdict]));
    if (c.pairs.length) {
      const ul = el('ul');
      for (const p of c.pairs) ul.append(el('li', '', `${p.a} vs ${p.b}: outlines differ by ${(100 * p.shapeDistance).toFixed(1)}% of their area (best alignment), spectra by ${sci(p.spectralDistance)} rms`));
      box.append(ul);
    }
    this.body.append(box);
    box.scrollIntoView({ block: 'nearest' });
  }
}
