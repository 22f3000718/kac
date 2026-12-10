// The story, end to end, in headless Chrome against the production build:
//  - the whole story at 1440x900 and 390x844, from the hero to the end card, checking each step and that the reveal's
//    words match what the investigation actually found;
//  - Chapter 2's fallback when the drawing is not star-shaped (a U shape), at both sizes;
//  - skipping from every step, Back, the arrow keys and Escape;
//  - a returning visitor (no hero), share links (copy, open, hear it back), the "Sound on?" cue and the hint when audio
//    does not start;
//  - the whole story again under prefers-reduced-motion.
// Usage: npm run smoke:story
import { openApp, playStory, shapePoints, SIZES } from './story-driver.mjs';
import { sleep } from './cdp.mjs';

let ok = true;
const check = (cond, what) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`);
  ok &&= !!cond;
};
const STEPS = ['tap', 'draw', 'notes', 'listen', 'investigate', 'reveal', 'pair', 'payoff', 'end'];

// The reveal title the outcome calls for (src/app/story.ts).
const expectedTitle = (o) => (o.bestFits && o.shapeError !== null && o.shapeError < 0.05 ? 'Usually, yes.' : o.bestFits ? 'Same sound, different shape.' : o.shapeError !== null && o.shapeError < 0.05 ? 'Close.' : 'Not this time.');

async function full(size, reduce = false) {
  const h = await openApp(SIZES[size], { reduce });
  const tag = `${SIZES[size].tag}${reduce ? ', reduced motion' : ''}`;
  try {
    const seen = [];
    await playStory(h, {
      onStep: async (id) => {
        const s = await h.state();
        const band = await h.band();
        seen.push(id);
        if (id === 'hero') check(s.hero && band.includes('Every shape makes its own sound.') && !s.story.active, `${tag}: first visit shows the hero`);
        if (id === 'revealed') {
          const o = s.story.outcome;
          check(o && o.title === expectedTitle(o) && band.includes(o.title), `${tag}: the reveal says "${o?.title}" for verdict ${o?.verdict}, best fits ${o?.bestFits}, shape error ${o?.shapeError === null ? 'n/a' : (100 * o.shapeError).toFixed(1) + '%'}`);
        }
        if (id === 'listen') check(s.story.fallback === '' && (await h.page.evaluate('window.__app.hear.hiddenKind')) === 'outline', `${tag}: Chapter 2 hides the visitor's own (star-shaped) drawing`);
        if (s.errors) check(false, `${tag}: draw errors at ${id}`);
      },
    });
    check(STEPS.every((st) => seen.includes(st)), `${tag}: every step reached (${seen.join(', ')})`);
    await h.page.evaluate("[...document.querySelectorAll('#band-main button')].find((b) => b.textContent === 'Play a drum').click()");
    await sleep(800);
    const s = await h.state();
    const bar = await h.page.evaluate("({ story: document.getElementById('ctl-story').hidden, draw: document.getElementById('ctl-draw').hidden })");
    check(!s.story.active && s.mode === 'draw' && bar.story && !bar.draw && s.errors === 0, `${tag}: the end card leads into free play (mode ${s.mode})`);
    // A returning visitor lands in free play: no hero.
    await h.page.call('Page.reload');
    await sleep(800);
    await h.page.waitFor('window.__app && window.__app.ready', 30_000);
    check(!(await h.page.evaluate('window.__app.hero')), `${tag}: a returning visitor gets no hero`);
  } finally {
    await h.close();
  }
}

await full('desktop');
await full('phone');

// Chapter 2 fallback, at both sizes: a U shape (not star-shaped) is drawn; the story says so and hides a ready-made drum.
for (const size of ['desktop', 'phone']) {
  const h = await openApp(SIZES[size]);
  try {
    await playStory(h, { kind: 'c', until: 'listen' });
    const s = await h.state();
    const kind = await h.page.evaluate('window.__app.hear.hiddenKind');
    const band = await h.band();
    check(s.story.fallback === 'not-star' && kind === 'game' && band.includes("can't describe") && band.includes('ready-made drum'), `${SIZES[size].tag} fallback: a U-shaped drawing (not star-shaped) is replaced by a ready-made drum, said plainly`);
  } finally {
    await h.close();
  }
}

// Skipping from every step, Back, keys.
{
  const h = await openApp(SIZES.desktop);
  try {
    await h.page.waitFor('window.__app.hero', 10_000);
    await h.click('#hero-play');
    for (let k = 0; k < STEPS.length; k++) {
      await h.page.evaluate('window.__app.storyControl.start()');
      for (let j = 0; j < k; j++) {
        await h.click('#story-next');
        await sleep(350);
      }
      const at = (await h.state()).story.step;
      await h.click('#story-skip');
      await sleep(500);
      const s = await h.state();
      const dom = await h.page.evaluate(`({ band: document.getElementById('band-main').children.length, bar: document.getElementById('ctl-story').hidden, ctl: !document.getElementById('ctl-' + window.__app.mode).hidden, strip: !document.getElementById('strip').classList.contains('off') })`);
      check(at === STEPS[k] && !s.story.active && dom.band === 0 && dom.bar && dom.ctl && dom.strip && s.errors === 0, `skip from step ${k + 1} (${at}): back in free play (${s.mode})`);
    }
    await h.page.evaluate('window.__app.storyControl.start()');
    for (let j = 0; j < 4; j++) {
      await h.click('#story-next');
      await sleep(300);
    }
    await h.click('#story-back');
    await sleep(300);
    check((await h.state()).story.step === 'listen', 'Back goes to the previous step');
    await h.page.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    await sleep(300);
    check((await h.state()).story.step === 'investigate', 'the right arrow key goes to the next step');
    await h.page.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(300);
    check(!(await h.state()).story.active, 'Escape skips the story');
    const focusable = await h.page.evaluate("['story-back', 'story-next', 'story-skip', 'story-action'].every((id) => document.getElementById(id).tagName === 'BUTTON')");
    check(focusable, 'story controls are buttons (keyboard and screen reader reachable)');
  } finally {
    await h.close();
  }
}

// Share links: draw, share (the link lands in the address bar when the clipboard is unavailable), open it elsewhere,
// and hear it back.
{
  const h = await openApp(SIZES.desktop);
  let link = '';
  try {
    await h.page.waitFor('window.__app.hero', 10_000);
    await h.click('#hero-play');
    const s = await h.stage();
    await h.stroke(shapePoints('blob', s.x, s.y, 170));
    await h.page.waitFor('window.__app.draw.level === "fine"', 30_000);
    await h.page.evaluate("navigator.clipboard.writeText = () => Promise.reject(new Error('no clipboard'))");
    await h.click('#share');
    await sleep(400);
    link = await h.page.evaluate('location.href');
    check(/#d=1\.[A-Za-z0-9_-]+$/.test(link) && (await h.page.evaluate("document.getElementById('cue').textContent")).includes('address bar'), `share: the link carries the outline in its fragment (${link.split('#')[1].length} characters)`);
  } finally {
    await h.close();
  }
  const g = await openApp(SIZES.desktop, { path: `index.html#${link.split('#')[1]}` });
  try {
    await sleep(500);
    check((await g.band()).includes('Someone sent you a drum.') && !(await g.page.evaluate('window.__app.hero')), 'share: opening the link offers the drum, not the hero');
    await g.click('#shared-hear');
    await g.page.waitFor('window.__app.mode === "hear" && window.__app.hear.hiddenReady', 60_000);
    check((await g.page.evaluate('window.__app.hear.hiddenKind')) === 'outline', 'share: "Hear it back" hides the shared drum as the mystery drum');
  } finally {
    await g.close();
  }
  const bad = await openApp(SIZES.desktop, { path: 'index.html#d=1.AAAA' });
  try {
    await sleep(600);
    check((await bad.page.evaluate("document.getElementById('cue').textContent")).includes("doesn't hold a drum") && (await bad.state()).errors === 0, 'share: a broken link gets a plain message, no crash');
  } finally {
    await bad.close();
  }
}

// Sound: the "Sound on?" cue on the first tap, and a visible hint when audio does not start (resume blocked).
{
  const h = await openApp(SIZES.desktop);
  try {
    await h.page.waitFor('window.__app.hero', 10_000);
    await h.click('#hero-play');
    await sleep(300);
    const c = await h.shapeCentre();
    await h.tap(c[0], c[1]);
    await sleep(200);
    check((await h.page.evaluate("document.getElementById('cue').textContent")).startsWith('Sound on?'), 'sound: a "Sound on?" cue after the first tap');
  } finally {
    await h.close();
  }
  const { openPage } = await import('./cdp.mjs');
  const page = await openPage('index.html', ['--window-size=1200,800']);
  try {
    await page.call('Page.enable');
    await page.call('Page.addScriptToEvaluateOnNewDocument', { source: 'AudioContext.prototype.resume = function () { return Promise.resolve(); };' });
    await page.call('Page.reload');
    await page.waitFor('window.__app && window.__app.ready', 30_000);
    await sleep(4500); // the suspended context is built in idle time after the intro
    await page.evaluate("document.getElementById('hero-play') && document.getElementById('hero-play').click()");
    const c = await page.evaluate("(() => { const r = document.getElementById('gl').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()");
    await page.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: c[0], y: c[1], button: 'left', clickCount: 1 });
    await page.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c[0], y: c[1], button: 'left', clickCount: 1 });
    await sleep(1200);
    const cue = await page.evaluate("({ text: document.getElementById('cue').textContent, warn: document.getElementById('cue').classList.contains('warn'), state: window.__app.sound.audio && window.__app.sound.audio.ctx.state })");
    check(cue.warn && cue.text.includes('silent switch') && cue.state !== 'running', `sound: when audio does not start (${cue.state}), a visible hint ("${cue.text.slice(0, 40)}…")`);
  } finally {
    await page.close();
  }
}

await full('phone', true);

console.log(ok ? 'STORY SMOKE PASS' : 'STORY SMOKE FAIL');
process.exitCode = ok ? 0 : 1;
