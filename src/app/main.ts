import './app.css';
import type { AppState, Ctx, Mode } from './context';
import { createDrawMode } from './drawMode';
import { Drums } from './drums';
import { createHearMode } from './hearMode';
import { createIsoMode } from './isoMode';
import { Sound } from './sound';
import { checkSupport } from './support';

const state: AppState = {
  ready: false,
  error: '',
  mode: '',
  drawErrors: [],
  draw: { drum: '', level: '', tilted: false, runs: [] },
  hear: { hiddenReady: false, investigation: null },
  iso: { done: false },
};
const exposed = window as unknown as { __app: AppState & { sound?: Sound } };
exposed.__app = state;

function main(): void {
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
  const statusEl = document.getElementById('status')!;
  const hintEl = document.getElementById('hint')!;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const repo = import.meta.env.VITE_REPO_URL as string | undefined;
  const source = document.getElementById('source') as HTMLAnchorElement;
  if (repo) source.href = `${repo.replace(/\/$/, '')}/blob/main/docs/BUILT_WITH_CLAUDE.md`;
  else source.hidden = true;

  let cssW = 1;
  let cssH = 1;
  let dpr = 1;
  const ctx: Ctx = {
    gl,
    canvas,
    ink,
    sound,
    drums,
    size: () => ({ w: cssW, h: cssH, dpr }),
    reducedMotion: () => motion.matches,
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
  };

  // Modes are built on first visit, so the first screen starts only the drawing workers.
  const factories: Record<string, (c: Ctx) => Mode> = { draw: createDrawMode, hear: createHearMode, iso: createIsoMode };
  const modes: Record<string, Mode> = {};
  const get = (name: string) => (modes[name] ??= factories[name](ctx));
  let mode = get('draw');
  const resize = () => {
    dpr = window.devicePixelRatio || 1;
    cssW = canvas.clientWidth;
    cssH = canvas.clientHeight;
    for (const c of [canvas, inkCanvas]) {
      c.width = Math.round(cssW * dpr);
      c.height = Math.round(cssH * dpr);
    }
    mode.layout();
  };
  new ResizeObserver(resize).observe(canvas);

  const setMode = (name: string) => {
    if (!factories[name]) name = 'draw';
    mode.exit();
    mode = get(name);
    state.mode = name;
    for (const b of document.querySelectorAll<HTMLButtonElement>('nav.modes button')) b.setAttribute('aria-selected', String(b.dataset.mode === name));
    for (const id of ['draw', 'hear', 'iso']) document.getElementById(`ctl-${id}`)!.hidden = id !== name;
    if (location.hash !== `#${name}` && !(name === 'draw' && !location.hash)) history.replaceState(null, '', `#${name}`);
    ctx.status('');
    // The side panel changes the stage's size; lay out after the browser has applied it.
    mode.enter();
    requestAnimationFrame(resize);
  };
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav.modes button')) b.onclick = () => setMode(b.dataset.mode!);
  window.addEventListener('hashchange', () => setMode(location.hash.slice(1)));

  const local = (ev: PointerEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [ev.clientX - r.left, ev.clientY - r.top];
  };
  canvas.addEventListener('pointerdown', (ev) => {
    void sound.start(); // audio may only start on a user gesture
    mode.down(ev, ...local(ev));
  });
  canvas.addEventListener('pointermove', (ev) => mode.move(ev, ...local(ev)));
  canvas.addEventListener('pointerup', (ev) => mode.up(ev, ...local(ev)));
  canvas.addEventListener('pointercancel', (ev) => mode.up(ev, ...local(ev)));

  let lastPrune = 0;
  let lastFrame = 0;
  let firstFrameAt: number | null = null;
  Object.defineProperty(exposed.__app, 'firstFrameAt', { get: () => firstFrameAt });
  const frame = (now: number) => {
    // At most about 60 frames a second: faster displays gain nothing visible, and the investigator's workers need the CPU.
    if (now - lastFrame < 15) {
      requestAnimationFrame(frame);
      return;
    }
    lastFrame = now;
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0.016, 0.024, 0.04, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      ink.setTransform(dpr, 0, 0, dpr, 0, 0);
      ink.clearRect(0, 0, cssW, cssH);
      if (now - lastPrune > 250) {
        lastPrune = now;
        sound.prune(sound.time(now));
      }
      mode.frame(now);
      firstFrameAt ??= performance.now();
    } catch (err) {
      state.drawErrors.push(String(err instanceof Error ? (err.stack ?? err.message) : err));
    }
    requestAnimationFrame(frame);
  };

  resize();
  setMode(location.hash.slice(1) || 'draw');
  requestAnimationFrame(frame);
  state.ready = true;
}

try {
  main();
} catch (err) {
  state.error = String(err);
  const s = document.getElementById('status');
  if (s) s.textContent = `error: ${String(err)}`;
}
