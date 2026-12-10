import './app.css';
import { HdrPipeline, LdrPipeline, type Pipeline } from '../render/post';
import { PARALLAX_MAX } from './camera';
import type { AppState, Ctx, Mode } from './context';
import { createDrawMode } from './drawMode';
import { Drums } from './drums';
import { createHearMode } from './hearMode';
import { createIsoMode } from './isoMode';
import { QualityGovernor, TIERS } from './quality';
import { decodeOutline } from './share';
import { card, Story } from './story';
import { Labels } from './labels';
import { timed } from './timing';
import { Sound } from './sound';
import { Strip } from './strip';
import { springStep } from './spring';
import { checkSupport } from './support';

const state: AppState = {
  ready: false,
  error: '',
  math: false,
  mode: '',
  drawErrors: [],
  slow: [],
  story: { active: false, step: '', index: -1, done: false, fallback: '', outcome: null },
  hero: false,
  draw: { drum: '', level: '', tilted: false, runs: [] },
  hear: { hiddenReady: false, hiddenKind: '', investigation: null },
  iso: { done: false, view: 'pair', check: null },
  render: { pipeline: 'ldr', tier: 0, dpr: 1, bloomMips: 0, samples: 0, frameMs: 0, note: '', log: { at: [], work: [] } },
};
// debug.slowFrameMs: busy-waits that long in every rendered frame (the adaptive-quality check forces slow frames).
// debug.afterFrame: called right after each frame is composited (the checks read pixels there; the clip recorder copies
// the canvas there).
const exposed = window as unknown as { __app: AppState & { sound?: Sound; debug: { slowFrameMs: number; afterFrame: (() => void) | null } } };
exposed.__app = Object.assign(state, { debug: { slowFrameMs: 0, afterFrame: null } });

function main(): void {
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const canvas = document.getElementById('gl') as HTMLCanvasElement;
  const inkCanvas = document.getElementById('ink') as HTMLCanvasElement;
  const support = checkSupport(canvas);
  if (!support.ok) {
    document.getElementById('fallback-reason')!.textContent = support.reason;
    document.getElementById('fallback')!.hidden = false;
    state.error = `unsupported: ${support.reason}`;
    return;
  }
  document.getElementById('app')!.hidden = false;
  const gl = support.gl;
  const ink = inkCanvas.getContext('2d')!;
  const sound = new Sound();
  exposed.__app.sound = sound;
  const drums = new Drums(gl, sound);
  const strip = new Strip(gl, document.getElementById('strip')!);
  // Phones: the side panel is a bottom sheet; collapsed, it shows one line (ctx.sheet); a tap opens it over the stage.
  const sideEl = document.getElementById('side')!;
  const peek = document.getElementById('sheet-peek') as HTMLButtonElement;
  const peekText = peek.querySelector('span')!;
  const setSheet = (open: boolean) => {
    sideEl.classList.toggle('open', open);
    peek.setAttribute('aria-expanded', String(open));
  };
  peek.onclick = () => setSheet(!sideEl.classList.contains('open'));
  const labels = new Labels(document.getElementById('labels')!);
  // The math layer: every technical detail, one switch away. Remembered across visits.
  const mathToggle = document.getElementById('math-toggle') as HTMLInputElement;
  const setMath = (on: boolean) => {
    state.math = on;
    mathToggle.checked = on;
    document.body.classList.toggle('math', on);
    try {
      localStorage.setItem('kac-math', on ? '1' : '0');
    } catch {
      // storage can be unavailable (private modes); the switch still works for this visit
    }
  };
  let stored: string | null = null;
  try {
    stored = localStorage.getItem('kac-math');
  } catch {
    stored = null;
  }
  setMath(stored === '1');
  mathToggle.addEventListener('change', () => setMath(mathToggle.checked));
  drums.reducedMotion = () => motion.matches;
  drums.state = state;
  const store = {
    get: (k: string) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set: (k: string, v: string) => {
      try {
        localStorage.setItem(k, v);
      } catch {
        // private modes: the page still works, it just forgets
      }
    },
  };
  let story: Story | null = null; // made once the shell is ready (it drives the modes)
  const bandMain = document.getElementById('band-main')!;
  const bandEl = document.getElementById('band')!;
  const cueEl = document.getElementById('cue')!;
  let cueTimer = 0;
  let cueWarn = false;
  const setCue = (text: string | null, warn = false, ms = 0) => {
    clearTimeout(cueTimer);
    cueWarn = warn && !!text;
    cueEl.textContent = text ?? '';
    cueEl.classList.toggle('warn', cueWarn);
    if (text && ms) cueTimer = window.setTimeout(() => setCue(null), ms);
  };
  // First-time captions: each shown once ever (remembered), one at a time, never during the story.
  const seen = new Set<string>((store.get('kac-seen') ?? '').split(',').filter(Boolean));
  const queue: string[] = [];
  let explaining = 0;
  const nextExplain = () => {
    if (explaining || cueWarn || !queue.length) return;
    const text = queue.shift()!;
    setCue(text, false);
    explaining = window.setTimeout(() => {
      explaining = 0;
      if (!cueWarn) setCue(null);
      nextExplain();
    }, 4200);
  };
  const statusEl = document.getElementById('status')!;
  const hintEl = document.getElementById('hint')!;
  const repo = import.meta.env.VITE_REPO_URL as string | undefined;
  const source = document.getElementById('source') as HTMLAnchorElement;
  if (repo) source.href = `${repo.replace(/\/$/, '')}/blob/main/docs/BUILT_WITH_CLAUDE.md`;
  else source.hidden = true;

  let cssW = 1;
  let cssH = 1;
  let dpr = 1; // WebGL canvas, capped by the quality tier
  let inkDpr = 1; // the 2D overlay keeps the device's ratio
  const quality = new QualityGovernor();
  let pipeline: Pipeline = new LdrPipeline(gl);
  let hdrJob: ReturnType<typeof HdrPipeline.prepare> | undefined;
  state.render.samples = pipeline.samples;
  // Pointer parallax: the pointer's offset from the stage centre (-1..1) on a gentle spring, at most 3 degrees.
  const PARALLAX = PARALLAX_MAX;
  const par = { tx: 0, ty: 0, x: { x: 0, v: 0 }, y: { x: 0, v: 0 }, last: 0 };
  window.addEventListener('pointermove', (ev) => {
    if (ev.pointerType !== 'mouse') return;
    const r = canvas.getBoundingClientRect();
    par.tx = Math.max(-1, Math.min(1, (2 * (ev.clientX - r.left)) / r.width - 1));
    par.ty = Math.max(-1, Math.min(1, (2 * (ev.clientY - r.top)) / r.height - 1));
  });
  const ctx: Ctx = {
    gl,
    canvas,
    ink,
    sound,
    drums,
    size: () => ({ w: cssW, h: cssH, dpr }),
    reducedMotion: () => motion.matches,
    parallax: () => (motion.matches ? { yaw: 0, pitch: 0 } : { yaw: -PARALLAX * par.x.x, pitch: PARALLAX * par.y.x }),
    status: (text) => {
      statusEl.textContent = text;
    },
    hint: (text, small) => {
      if (text === null) hintEl.classList.add('gone');
      else {
        hintEl.replaceChildren(text, ...(small ? [Object.assign(document.createElement('small'), { textContent: small })] : []));
        hintEl.classList.remove('gone');
      }
    },
    side: document.getElementById('side')!,
    state,
    strip,
    labels,
    stageRect: () => {
      const y = bandEl.offsetHeight + 4;
      return { x: 0, y, w: cssW, h: Math.max(1, Math.min(cssH, strip.el.offsetTop - 8) - y) };
    },
    math: () => state.math,
    sheet: (text) => {
      peekText.textContent = text;
    },
    band: (content) => {
      bandMain.replaceChildren(...(content ? [content] : []));
      requestAnimationFrame(() => mode.layout());
    },
    cue: (text, warn) => setCue(text, warn),
    explain: (key, text) => {
      if (seen.has(key) || story?.isActive || state.hero) return;
      seen.add(key);
      store.set('kac-seen', [...seen].join(','));
      queue.push(text);
      nextExplain();
    },
    go: (name) => switchMode(name),
    api: (name) => get(name).api as never,
    storyActive: () => !!story?.isActive,
  };

  // Modes are built on first visit, so the first screen starts only the drawing workers.
  const factories: Record<string, (c: Ctx) => Mode> = { draw: createDrawMode, hear: createHearMode, iso: createIsoMode };
  const modes: Record<string, Mode> = {};
  const get = (name: string) => (modes[name] ??= timed(state, `build mode ${name}`, () => factories[name](ctx)));
  let mode = get('draw');
  const resize = () => {
    inkDpr = window.devicePixelRatio || 1;
    dpr = Math.min(inkDpr, TIERS[quality.tier].dpr);
    cssW = canvas.clientWidth;
    cssH = canvas.clientHeight;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
    inkCanvas.width = Math.max(1, Math.round(cssW * inkDpr));
    inkCanvas.height = Math.max(1, Math.round(cssH * inkDpr));
    pipeline.resize(canvas.width, canvas.height);
    Object.assign(state.render, { tier: quality.tier, dpr, bloomMips: pipeline.hdr ? TIERS[quality.tier].bloomMips : 0 });
    mode.layout();
  };
  quality.onChange = () => resize();
  // The HDR pipeline (float targets, bloom) compiles in the background once the first frame is on screen.
  const upgrade = () => {
    if (hdrJob === undefined) {
      hdrJob = HdrPipeline.prepare(gl);
      if (!hdrJob) state.render.note = 'no float render targets: LDR, no bloom';
      return;
    }
    if (!hdrJob || !hdrJob.ready()) return;
    const job = hdrJob;
    hdrJob = null;
    try {
      const p = job.create();
      p.resize(canvas.width, canvas.height);
      pipeline.dispose();
      pipeline = p;
      drums.hdr = true;
      Object.assign(state.render, { pipeline: 'hdr', samples: p.samples, bloomMips: TIERS[quality.tier].bloomMips });
    } catch (err) {
      state.render.note = `HDR pipeline unavailable: ${err instanceof Error ? err.message : String(err)}`;
    }
  };
  new ResizeObserver(resize).observe(canvas);

  const setMode = (name: string) => {
    if (!factories[name]) name = 'draw';
    mode.exit();
    setSheet(false);
    mode = get(name);
    state.mode = name;
    for (const b of document.querySelectorAll<HTMLButtonElement>('nav.modes button')) b.setAttribute('aria-selected', String(b.dataset.mode === name));
    for (const id of ['draw', 'hear', 'iso']) document.getElementById(`ctl-${id}`)!.hidden = id !== name || !!story?.isActive;
    if (location.hash !== `#${name}` && !(name === 'draw' && !location.hash)) history.replaceState(null, '', `#${name}`);
    ctx.status('');
    // The side panel changes the stage's size; lay out after the browser has applied it.
    mode.enter();
    requestAnimationFrame(resize);
  };
  // Mode switches crossfade through the View Transitions API where it exists; otherwise they are instant.
  const switchMode = (name: string) => {
    if (name === state.mode) return;
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    if (doc.startViewTransition) doc.startViewTransition(() => setMode(name));
    else setMode(name);
  };
  // A tab chosen by hand ends the story (or the hero) and goes straight to that mode.
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav.modes button'))
    b.onclick = () => {
      if (story?.isActive) story.end();
      if (state.hero) closeHero();
      switchMode(b.dataset.mode!);
    };
  window.addEventListener('hashchange', () => {
    if (location.hash.startsWith('#d=')) openShared(location.hash.slice(3));
    else switchMode(location.hash.slice(1) || 'draw');
  });

  const local = (ev: PointerEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [ev.clientX - r.left, ev.clientY - r.top];
  };
  canvas.addEventListener('pointerdown', (ev) => {
    void sound.start(); // audio may only start on a user gesture
    if (state.hero) closeHero(); // playing straight away is the same as "Just play"
    mode.down(ev, ...local(ev));
  });
  // The first gesture anywhere: a small "Sound on?" cue, and a visible hint if audio does not start.
  let soundChecked = false;
  document.addEventListener(
    'pointerdown',
    () => {
      if (soundChecked) {
        if (cueWarn && sound.audio?.ctx.state === 'running') setCue(null);
        return;
      }
      soundChecked = true;
      if (!state.hero) setCue('Sound on? Turn your volume up.', false, 3000);
      void sound.start().then(() =>
        setTimeout(() => {
          if (sound.audio?.ctx.state !== 'running') setCue('No sound yet. Tap again and check your volume. On an iPhone, the silent switch also mutes web pages.', true);
        }, 500),
      );
    },
    true,
  );
  canvas.addEventListener('pointermove', (ev) => mode.move(ev, ...local(ev)));
  canvas.addEventListener('pointerup', (ev) => mode.up(ev, ...local(ev)));
  canvas.addEventListener('pointercancel', (ev) => mode.up(ev, ...local(ev)));

  let lastPrune = 0;
  let firstFrameAt: number | null = null;
  Object.defineProperty(exposed.__app, 'firstFrameAt', { get: () => firstFrameAt });
  Object.defineProperty(exposed.__app, 'parallax', { value: () => ctx.parallax() });
  // Shapes on the stage in page CSS px, for the layout check.
  Object.defineProperty(exposed.__app, 'shapes', {
    value: () => {
      const r = canvas.getBoundingClientRect();
      return (mode.shapes?.() ?? []).map((p) => p.map((v, i) => v + (i % 2 ? r.top : r.left)));
    },
  });
  const frame = (now: number) => {
    // About 60 frames a second on any display: faster ones gain nothing visible, and the investigator's workers need the CPU.
    const render = quality.frame(now);
    state.render.frameMs = quality.ema;
    if (!render) {
      requestAnimationFrame(frame);
      return;
    }
    const work0 = performance.now();
    const dt = Math.min(0.1, (now - (par.last || now)) / 1000);
    par.last = now;
    springStep(par.x, par.tx, 6, 1, dt);
    springStep(par.y, par.ty, 6, 1, dt);
    try {
      if (firstFrameAt !== null) upgrade();
      pipeline.begin();
      ink.setTransform(inkDpr, 0, 0, inkDpr, 0, 0);
      ink.clearRect(0, 0, cssW, cssH);
      if (now - lastPrune > 250) {
        lastPrune = now;
        sound.prune(sound.time(now));
      }
      labels.begin();
      mode.frame(now);
      labels.end();
      pipeline.end({ bloomMips: TIERS[quality.tier].bloomMips, time: motion.matches ? 0 : now / 1000, grain: true });
      exposed.__app.debug.afterFrame?.();
      firstFrameAt ??= performance.now();
      const log = state.render.log;
      log.at.push(now);
      log.work.push(performance.now() - work0);
      if (log.at.length > 2000) {
        log.at.splice(0, 1000);
        log.work.splice(0, 1000);
      }
      const slow = exposed.__app.debug.slowFrameMs;
      if (slow > 0) for (const t = performance.now(); performance.now() - t < slow; );
    } catch (err) {
      state.drawErrors.push(String(err instanceof Error ? (err.stack ?? err.message) : err));
    }
    requestAnimationFrame(frame);
  };

  // The story, the hero for first visits, and share links.
  const controls = (show: boolean) => {
    for (const id of ['draw', 'hear', 'iso']) document.getElementById(`ctl-${id}`)!.hidden = !show || id !== state.mode;
  };
  story = new Story(ctx, {
    controls,
    ended: () => store.set('kac-visited', '1'),
  });
  const closeHero = () => {
    if (!state.hero) return;
    state.hero = false;
    store.set('kac-visited', '1');
    ctx.band(null);
    if (state.mode === 'draw') ctx.hint('Tap the drum.', 'Or draw your own.');
  };
  const showHero = () => {
    state.hero = true;
    ctx.hint(null);
    ctx.band(
      card({
        h1: true,
        title: 'Every shape makes its own sound.',
        body: "Draw any shape and hear it as a drum. Then watch the computer try to work out the shape from the sound alone, and see when it can't.",
        buttons: [
          { label: 'Start the story (1 min)', primary: true, id: 'hero-story', onClick: () => (closeHero(), story!.start()) },
          { label: 'Just play', id: 'hero-play', onClick: closeHero },
        ],
      }),
    );
  };
  const openShared = (code: string) => {
    const outline = decodeOutline(code);
    closeHero();
    if (!outline) {
      setCue("That link doesn't hold a drum this page can play.", true);
      return;
    }
    // The stage stays empty behind the prompt: the intro drum is not the drum that was sent.
    ctx.hint(null);
    ctx.api('draw').clear();
    ctx.band(
      card({
        title: 'Someone sent you a drum.',
        body: 'Can you hear its shape? Listen to it and let the computer work it out from the sound alone, or just look at it.',
        buttons: [
          { label: 'Hear it back', primary: true, id: 'shared-hear', onClick: () => (ctx.band(null), ctx.api('hear').hide({ kind: 'outline', outline, label: 'the shared drum' }), switchMode('hear')) },
          {
            label: 'Show me the drum',
            id: 'shared-show',
            onClick: () => {
              ctx.band(null);
              switchMode('draw');
              const why = ctx.api('draw').load(outline);
              if (why) setCue(why, true);
            },
          },
        ],
      }),
    );
  };
  const about = document.getElementById('about') as HTMLDialogElement;
  document.getElementById('about-open')!.onclick = () => about.showModal();
  document.getElementById('about-close')!.onclick = () => about.close();
  document.getElementById('about-story')!.onclick = () => {
    about.close();
    closeHero();
    story!.start();
  };
  if (repo) {
    const base = repo.replace(/\/$/, '');
    document.getElementById('about-links')!.innerHTML = `How it was built: the <a href="${base}#readme">README</a> and <a href="${base}/blob/main/docs/BUILT_WITH_CLAUDE.md">BUILT_WITH_CLAUDE.md</a>.`;
  }

  resize();
  const hash = location.hash;
  setMode(hash.startsWith('#d=') ? 'draw' : hash.slice(1) || 'draw');
  if (hash.startsWith('#d=')) openShared(hash.slice(3));
  else if (!hash && !store.get('kac-visited')) showHero();
  Object.defineProperty(exposed.__app, 'storyControl', { value: story });
  requestAnimationFrame(frame);
  state.ready = true;
  // Audio is built ahead of the first tap, once the intro has played, in idle time.
  const idle = (cb: () => void) => ('requestIdleCallback' in window ? requestIdleCallback(cb, { timeout: 1500 }) : setTimeout(cb, 200));
  setTimeout(() => idle(() => void sound.prepare()), 2200);
}

try {
  main();
} catch (err) {
  state.error = String(err);
  const s = document.getElementById('status');
  if (s) s.textContent = `error: ${String(err)}`;
}
