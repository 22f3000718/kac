import { isStarShaped } from '../geom/kernel';
import type { Ctx, HiddenSpec } from './context';

// The story: three short chapters, each step something the visitor does, then why it matters. It drives the real
// modes through their APIs (nothing is faked: Chapter 2 reports whatever the investigation actually found). Skippable at
// any point, Back and Next, progress dots, arrow keys and Escape.

export function card(o: { chapter?: string; title: string; body?: string; h1?: boolean; note?: string; buttons?: { label: string; primary?: boolean; id?: string; onClick: () => void }[] }): HTMLElement {
  const el = document.createElement('div');
  el.className = 'card';
  if (o.chapter) el.append(Object.assign(document.createElement('div'), { className: 'chapter', textContent: o.chapter }));
  el.append(Object.assign(document.createElement(o.h1 ? 'h1' : 'h2'), { textContent: o.title }));
  if (o.body) el.append(Object.assign(document.createElement('p'), { textContent: o.body }));
  if (o.note) el.append(Object.assign(document.createElement('p'), { className: 'note', textContent: o.note }));
  if (o.buttons?.length) {
    const row = document.createElement('div');
    row.className = 'row';
    for (const b of o.buttons) {
      const btn = Object.assign(document.createElement('button'), { className: `btn${b.primary ? ' primary' : ''}`, textContent: b.label });
      if (b.id) btn.id = b.id;
      btn.onclick = b.onClick;
      row.append(btn);
    }
    el.append(row);
  }
  return el;
}

const CHAPTERS = ['', 'Every shape has its own sound', 'Can you work backwards?', 'But not always'];
const FALLBACK_GAME = 3; // the ready-made mystery drum when the visitor's own cannot be used

interface Step {
  id: string;
  chapter: number;
  title(): string;
  body(): string;
  action?: { label(): string; run(): void; enabled(): boolean };
  enter(forward: boolean): void;
  done?(): boolean;
  auto?: number; // ms after done() before moving on by itself; absent: Next becomes the main button instead
  buttons?: { label: string; primary?: boolean; mode: string }[];
}

export class Story {
  private i = 0;
  private active = false;
  private timer = 0;
  private token = 0;
  private autoAt = 0;
  private base = { intro: 0, drawn: 0, listens: 0, both: 0, drum: '' };
  private narration = '';
  private revealed = false;
  private readonly steps: Step[];
  private readonly bar = document.getElementById('ctl-story')!;
  private readonly dots = document.getElementById('story-dots')!;
  private readonly back = document.getElementById('story-back') as HTMLButtonElement;
  private readonly action = document.getElementById('story-action') as HTMLButtonElement;
  private readonly next = document.getElementById('story-next') as HTMLButtonElement;
  private readonly skip = document.getElementById('story-skip') as HTMLButtonElement;

  constructor(
    private readonly ctx: Ctx,
    private readonly shell: { controls(show: boolean): void; ended(): void },
  ) {
    const st = ctx.state.story;
    const draw = () => ctx.api('draw');
    const hear = () => ctx.api('hear');
    const iso = () => ctx.api('iso');
    const strip = (on: boolean) => ctx.strip.setVisible(on);
    const ownDrum = () => hear().hidden()?.kind === 'outline' && st.fallback === '';
    this.steps = [
      {
        id: 'tap',
        chapter: 1,
        title: () => 'Tap the drum.',
        body: () => 'It is a drum skin stretched over this shape. Tap anywhere on it and listen.',
        enter: () => {
          ctx.go('draw');
          draw().intro();
          strip(false);
        },
        done: () => draw().strikes().intro > this.base.intro,
        auto: 1600,
      },
      {
        id: 'draw',
        chapter: 1,
        title: () => 'Now draw your own.',
        body: () => 'Draw a closed loop with your finger or the mouse, ending where you started. Any shape works.',
        enter: () => {
          ctx.go('draw');
          strip(false);
        },
        done: () => !!draw().drawn() && ctx.state.draw.drum !== this.base.drum,
        auto: 700,
      },
      {
        id: 'notes',
        chapter: 1,
        title: () => 'Tap your drum.',
        body: () => 'Each line in the strip below is one note your drum plays. A different shape plays a different set of notes.',
        enter: () => {
          ctx.go('draw');
          strip(true);
        },
        done: () => draw().strikes().drawn + draw().strikes().intro > this.base.drawn + this.base.intro,
      },
      {
        id: 'listen',
        chapter: 2,
        title: () => (ownDrum() ? 'We hid your drum.' : 'We hid a drum.'),
        body: () =>
          (st.fallback === 'not-star' ? "Your drawing folds back on itself in a way this search can't describe, so we hid a ready-made drum instead. " : '') +
          'Now you can only hear it, like a drum behind a curtain. Tap the mystery drum to listen.',
        action: { label: () => 'Listen', run: () => hear().listen(), enabled: () => true },
        enter: (forward) => {
          ctx.go('hear');
          strip(true);
          if (!forward && hear().hidden()) return;
          // The visitor's own drawing when the smooth search can describe it (a star-shaped outline), else a preset.
          const own = draw().drawn();
          let spec: HiddenSpec;
          if (own && isStarShaped(own)) {
            st.fallback = '';
            spec = { kind: 'outline', outline: own, label: 'your drum' };
          } else {
            st.fallback = own ? 'not-star' : 'no-drawing';
            spec = { kind: 'game', game: FALLBACK_GAME };
          }
          hear().hide(spec);
          this.base.listens = hear().listens();
        },
        done: () => hear().listens() > this.base.listens,
        auto: 1500,
      },
      {
        id: 'investigate',
        chapter: 2,
        title: () => 'Work out its shape from the sound.',
        body: () => this.narration || 'Press Investigate. Three searches start from round drums and reshape them step by step, keeping each change that brings their sound closer to the mystery drum.',
        action: {
          label: () => (this.running() ? 'Investigating…' : 'Investigate'),
          run: () => hear().investigate(),
          enabled: () => !this.running() && !this.investigated(),
        },
        enter: () => {
          ctx.go('hear');
          strip(true);
          this.narration = this.investigated() ? 'Done: the searches have finished.' : '';
          hear().onEvent((e) => {
            if (e.type === 'estimates') this.narration = 'Just from the notes, it can already tell how big the drum is. Now the searches reshape their drums: watch the outlines change.';
            else if (e.type === 'progress' && !this.narration) this.narration = 'Watch the outlines change: every step brings a search’s sound closer to the mystery drum.';
            else if (e.type === 'done') this.narration = 'Done: the searches have finished.';
            this.render();
          });
        },
        done: () => this.investigated(),
        auto: 900,
      },
      {
        id: 'reveal',
        chapter: 2,
        title: () => {
          if (!this.revealed) return 'Now reveal the drum.';
          const o = hear().outcome();
          if (o && o.bestFits && o.shapeError !== null && o.shapeError < 0.05) return 'Usually, yes.';
          if (o && o.bestFits) return 'Same sound, different shape.';
          if (o && o.shapeError !== null && o.shapeError < 0.05) return 'Close.';
          return 'Not this time.';
        },
        body: () => {
          if (!this.investigated()) return 'The searches are still finishing. Reveal will be ready in a moment.';
          if (!this.revealed) return `Press Reveal to see the true outline of ${ownDrum() ? 'the drum you drew' : 'the hidden drum'}, dashed, over what the searches found.`;
          const o = hear().outcome();
          const who = ownDrum() ? 'the drum you drew' : 'the hidden drum';
          if (o && o.bestFits && o.shapeError !== null && o.shapeError < 0.05) return `From its sound alone, the search found ${who}: the dashed true outline sits right on the search's drum (they differ by ${(100 * o.shapeError).toFixed(1)}% of the area).`;
          if (o && o.bestFits) return `The searches found a drum that sounds like ${who} but is shaped differently (${(100 * (o.shapeError ?? 0)).toFixed(0)}% of the area). Hold that thought: the next chapter shows that this can really happen.`;
          if (o && o.shapeError !== null && o.shapeError < 0.05) return `The best search came within ${(100 * o.shapeError).toFixed(1)}% of ${who}, but its sound did not quite pass the strict test (its notes must match to 0.1%).`;
          return `No search matched the sound of ${who} closely enough. The searches use smooth, rounded shapes, and it may have details they can't describe.`;
        },
        action: {
          label: () => 'Reveal',
          run: () => {
            hear().reveal();
            this.revealed = true;
            const o = hear().outcome();
            st.outcome = o ? { ...o, title: this.steps[this.i].title() } : null;
          },
          enabled: () => this.investigated() && !this.revealed,
        },
        enter: () => {
          ctx.go('hear');
          strip(true);
          // Arriving by Next without an investigation: start one, so Reveal has something true to show.
          if (!this.investigated() && !this.running()) hear().investigate();
        },
        done: () => this.revealed,
      },
      {
        id: 'pair',
        chapter: 3,
        title: () => 'Two different drums.',
        body: () => (iso().ready() ? 'These two shapes are not the same. Press Strike both to play them together, and watch the notes in the strip.' : 'These two shapes are not the same. They are being tuned: one moment.'),
        action: { label: () => 'Strike both', run: () => iso().strikeBoth(), enabled: () => iso().ready() },
        enter: () => {
          ctx.go('iso');
          strip(true);
          iso().view('pair');
          this.base.both = iso().bothStrikes();
        },
        done: () => iso().bothStrikes() > this.base.both,
        auto: 2600,
      },
      {
        id: 'payoff',
        chapter: 3,
        title: () => 'Exactly the same notes.',
        body: () => 'Their lines in the strip match one for one: no one could tell these two drums apart by ear. In 1966 the mathematician Mark Kac asked, “Can one hear the shape of a drum?” In 1992 Carolyn Gordon, David Webb and Scott Wolpert showed that the answer is no, with drums like these.',
        action: { label: () => 'Strike both again', run: () => iso().strikeBoth(), enabled: () => iso().ready() },
        enter: () => {
          ctx.go('iso');
          strip(true);
          iso().view('pair');
        },
        done: () => true,
      },
      {
        id: 'end',
        chapter: 0,
        title: () => 'Why this matters',
        body: () => 'Seismologists work out what is inside the Earth from the way it vibrates after an earthquake, so hearing a shape is a real tool, with real limits. Computers also use a shape’s notes as a fingerprint, to recognize and compare shapes.',
        enter: () => strip(true),
        done: () => true,
        buttons: [
          { label: 'Play a drum', primary: true, mode: 'draw' },
          { label: 'Hear it back', mode: 'hear' },
          { label: 'Two drums, one sound', mode: 'iso' },
        ],
      },
    ];
    this.back.onclick = () => this.go(this.i - 1, false);
    this.next.onclick = () => this.go(this.i + 1, true);
    this.skip.onclick = () => this.end();
    this.action.onclick = () => {
      this.steps[this.i].action?.run();
      this.render();
    };
    document.addEventListener('keydown', (ev) => {
      if (!this.active || ev.altKey || ev.ctrlKey || ev.metaKey || (ev.target as HTMLElement).closest?.('input, textarea, dialog')) return;
      if (ev.key === 'ArrowRight' && this.i < this.steps.length - 1) this.go(this.i + 1, true);
      else if (ev.key === 'ArrowLeft' && this.i > 0) this.go(this.i - 1, false);
      else if (ev.key === 'Escape') this.end();
      else return;
      ev.preventDefault();
    });
  }

  private running(): boolean {
    const inv = this.ctx.state.hear.investigation;
    return !!inv && inv.kind === 'mystery' && !inv.done;
  }

  private investigated(): boolean {
    const inv = this.ctx.state.hear.investigation;
    return !!inv && inv.kind === 'mystery' && inv.done && !inv.error;
  }

  get isActive(): boolean {
    return this.active;
  }

  start(): void {
    this.active = true;
    this.revealed = false;
    this.narration = '';
    Object.assign(this.ctx.state.story, { active: true, done: false, fallback: '', outcome: null });
    this.shell.controls(false);
    this.bar.hidden = false;
    this.dots.replaceChildren(
      ...this.steps.flatMap((s, k) => {
        const li = document.createElement('li');
        li.setAttribute('aria-label', `Step ${k + 1} of ${this.steps.length}`);
        return k > 0 && s.chapter !== this.steps[k - 1].chapter ? [Object.assign(document.createElement('li'), { className: 'gap' }), li] : [li];
      }),
    );
    clearInterval(this.timer);
    this.timer = window.setInterval(() => this.poll(), 200);
    this.go(0, true);
  }

  end(): void {
    if (!this.active) return;
    this.active = false;
    clearInterval(this.timer);
    this.ctx.api('hear').onEvent(null);
    Object.assign(this.ctx.state.story, { active: false, step: '' });
    this.ctx.strip.setVisible(true);
    this.ctx.band(null);
    this.bar.hidden = true;
    this.shell.controls(true);
    this.shell.ended();
  }

  private go(k: number, forward: boolean): void {
    if (k < 0 || k >= this.steps.length) return;
    this.i = k;
    this.token++;
    this.autoAt = 0;
    const s = this.steps[k];
    const draw = this.ctx.api('draw');
    this.base.intro = draw.strikes().intro;
    this.base.drawn = draw.strikes().drawn;
    this.base.drum = this.ctx.state.draw.drum;
    if (s.id === 'reveal' && !forward) this.revealed = this.revealed && this.investigated();
    if (s.id === 'listen' && forward) this.revealed = false;
    Object.assign(this.ctx.state.story, { step: s.id, index: k, done: s.id === 'end' });
    s.enter(forward);
    this.render();
    (s.action && s.action.enabled() ? this.action : s.id === 'end' ? this.skip : this.next).focus({ preventScroll: true });
  }

  private poll(): void {
    if (!this.active) return;
    const s = this.steps[this.i];
    if (s.done?.() && s.auto !== undefined && s.id !== 'end') {
      const now = performance.now();
      if (!this.autoAt) this.autoAt = now + s.auto;
      else if (now >= this.autoAt) {
        this.go(this.i + 1, true);
        return;
      }
    }
    this.render();
  }

  private lastKey = '';
  private render(): void {
    const s = this.steps[this.i];
    const title = s.title(), body = s.body();
    const key = `${this.i}|${title}|${body}|${s.action?.label()}|${s.action?.enabled()}|${s.done?.()}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.ctx.band(
      card({
        chapter: s.chapter ? `Chapter ${s.chapter} of 3 · ${CHAPTERS[s.chapter]}` : 'The end of the story',
        title,
        body,
        buttons: s.buttons?.map((b) => ({ label: b.label, primary: b.primary, onClick: () => (this.end(), this.ctx.go(b.mode)) })),
      }),
    );
    const lis = [...this.dots.querySelectorAll('li:not(.gap)')];
    lis.forEach((li, k) => (li.className = k < this.i ? 'done' : k === this.i ? 'on' : ''));
    this.back.hidden = this.i === 0;
    this.next.hidden = s.id === 'end';
    this.skip.textContent = s.id === 'end' ? 'Close the story' : 'Skip the story';
    if (s.action) {
      this.action.hidden = false;
      this.action.textContent = s.action.label();
      this.action.disabled = !s.action.enabled();
    } else this.action.hidden = true;
    // Once a step's own action is done and it does not move on by itself, Next becomes the main button.
    const nextMain = !s.action || !s.action.enabled() || !!s.done?.();
    this.next.className = `btn${nextMain && s.auto === undefined ? ' primary' : ''}`;
    this.action.className = `btn${nextMain && s.auto === undefined ? '' : ' primary'}`;
  }
}
