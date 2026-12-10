// Layout and contrast check of the app (production build) at 1440x900 and 390x844, in every mode and state, with the
// math layer off and on where it matters. In each state:
//  - text boxes (the client rects of every visible text node) must not intersect each other;
//  - text boxes and boxed components (the sound tile, the hint, the toast) must not intersect a drawn shape (the
//    outlines the modes report through window.__app.shapes(), projected to the page);
//  - no text may be clipped: inside the viewport, inside every ancestor that clips without scrolling, and not cut by
//    an ellipsis;
//  - every text meets WCAG AA contrast (4.5:1, or 3:1 for large text) against its effective background (the
//    composited backgrounds of its ancestors over the page colour; text over the stage sits on the page colour, and
//    the shape check keeps it off the drums). Disabled controls are exempt, as in WCAG.
// Usage: npm run check:layout
import { openPage, sleep } from './cdp.mjs';

import { makeVerifier } from './layout-probe.mjs';
import { openApp, playStory, SIZES } from './story-driver.mjs';

const { verify, result } = makeVerifier();
let ok = true;

for (const v of [
  { tag: '1440x900', width: 1440, height: 900, dpr: 1, mobile: false },
  { tag: '390x844', width: 390, height: 844, dpr: 3, mobile: true },
]) {
  const page = await openPage('index.html?seed=1&order=1', ['--autoplay-policy=no-user-gesture-required', `--window-size=${v.width},${v.height}`, '--ignore-gpu-blocklist']);
  try {
    await page.call('Emulation.setDeviceMetricsOverride', { width: v.width, height: v.height, deviceScaleFactor: v.dpr, mobile: v.mobile });
    if (v.mobile) await page.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.call('Page.reload');
    await sleep(500);
    await page.waitFor('window.__app && window.__app.ready', 30_000);
    const click = (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
    const math = async (on) => {
      if ((await page.evaluate('window.__app.math')) !== on) await click('#math-toggle');
      await sleep(150);
    };
    const r = await page.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    const mouse = (type, x, y) => page.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...(type === 'mouseMoved' ? { buttons: 1 } : {}) });
    const touch = (type, x, y) => page.call('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const down = (x, y) => (v.mobile ? touch('touchStart', x, y) : mouse('mouseMoved', x, y).then(() => mouse('mousePressed', x, y)));
    const move = (x, y) => (v.mobile ? touch('touchMove', x, y) : mouse('mouseMoved', x, y));
    const up = (x, y) => (v.mobile ? touch('touchEnd') : mouse('mouseReleased', x, y));
    const tap = async (x, y) => {
      await down(x, y);
      await up(x, y);
    };
    const tag = (s) => `${v.tag} ${s}`;

    await sleep(2600);
    await verify(page, tag('draw: first screen (intro)'));
    const R = Math.min(r.w, r.h);
    const cx = r.x + r.w / 2, cy = r.y + (r.h - 90) / 2;
    const pts = Array.from({ length: 73 }, (_, i) => [cx + R * 0.32 * Math.cos((2 * Math.PI * i) / 72), cy + R * 0.25 * Math.sin((2 * Math.PI * i) / 72)]);
    await down(...pts[0]);
    for (const p of pts.slice(1)) await move(...p);
    await up(...pts.at(-1));
    await page.waitFor('window.__app.draw.level === "fine"', 30_000);
    await tap(cx, cy);
    await sleep(1500);
    await verify(page, tag('draw: drum ringing'));
    await math(true);
    await verify(page, tag('draw: drum, math layer'));
    await math(false);
    const arc = pts.slice(0, 30);
    await down(arc[0][0], arc[0][1] - R * 0.6);
    for (const p of arc.slice(1)) await move(p[0], p[1] - R * 0.6);
    await up(arc.at(-1)[0], arc.at(-1)[1] - R * 0.6);
    await sleep(400);
    await verify(page, tag('draw: rejected stroke with its message'));

    await click('[data-mode="hear"]');
    await page.waitFor('window.__app.hear.hiddenReady', 60_000);
    await sleep(400);
    await verify(page, tag('hear: step 1, listen'));
    await click('#listen');
    await sleep(300);
    await click('#investigate');
    await sleep(3500);
    await verify(page, tag('hear: searches running'));
    await page.waitFor('window.__app.hear.investigation && window.__app.hear.investigation.done', 240_000);
    await sleep(500);
    await verify(page, tag('hear: verdict'));
    await click('#reveal');
    await sleep(1500);
    await verify(page, tag('hear: revealed'));
    await math(true);
    await verify(page, tag('hear: revealed, math layer'));
    if (v.mobile) {
      await click('#sheet-peek');
      await sleep(300);
      await verify(page, tag('hear: bottom sheet open, math layer'));
      await click('#sheet-peek');
    }
    await math(false);

    await click('[data-mode="iso"]');
    await page.waitFor('window.__app.iso.done', 60_000);
    await click('#strike-both');
    await sleep(500);
    await verify(page, tag('iso: the pair'));
    await math(true);
    await verify(page, tag('iso: the pair, math layer'));
    await math(false);
    for (const kind of ['gww', 'decoy']) {
      await click(`[data-view="${kind}"]`);
      await sleep(300);
      await page.waitFor(`window.__app.iso.check && window.__app.iso.check.kind === "${kind}" && window.__app.iso.check.done`, 120_000);
      await sleep(400);
      await verify(page, tag(`iso: ${kind} candidates`));
      await click('#iso-reveal');
      await sleep(300);
      await verify(page, tag(`iso: ${kind} candidates revealed`));
      if (v.mobile) {
        await click('#sheet-peek');
        await sleep(300);
        await verify(page, tag(`iso: ${kind} bottom sheet open`));
        await click('#sheet-peek');
      }
    }
    // Negative controls: a label planted on a shape, two overlapping labels and low-contrast text must be caught.
    await page.evaluate(`(() => {
      const p = window.__app.shapes()[0];
      let x = 0, y = 0; for (let i = 0; i < p.length; i += 2) { x += p[i]; y += p[i + 1]; } x /= p.length / 2; y /= p.length / 2;
      const s = document.getElementById('stage').getBoundingClientRect();
      const add = (text, dx, dy, color) => { const d = document.createElement('div'); d.className = 'lbl control'; d.textContent = text; d.style.left = (x - s.left + dx) + 'px'; d.style.top = (y - s.top + dy) + 'px'; if (color) d.style.color = color; document.getElementById('stage').append(d); };
      add('control on a shape', 0, 0);
      add('control overlap A', 0, 60);
      add('control overlap B', 10, 64);
      add('control low contrast', 0, -80, '#2a2f38');
    })()`);
    const caught = await verify(page, 'controls', true);
    await page.evaluate("document.querySelectorAll('.control').forEach((e) => e.remove())");
    const hit = (re) => caught.some((m) => re.test(m));
    const controls = [hit(/"control on a shape" overlaps shape/), hit(/"control overlap A" overlaps "control overlap B"/), hit(/"control low contrast" contrast/)];
    console.log(`control (${v.tag}): planted label on a shape ${controls[0] ? 'caught' : 'NOT caught'}; overlapping labels ${controls[1] ? 'caught' : 'NOT caught'}; low contrast ${controls[2] ? 'caught' : 'NOT caught'}`);
    ok &&= controls.every(Boolean);
  } finally {
    await page.close();
  }
}
// Every step of the story, at both sizes (the hero, each chapter's steps, the reveal, the end card), and the About panel.
for (const size of ['desktop', 'phone']) {
  const h = await openApp(SIZES[size]);
  try {
    await playStory(h, { onStep: (id) => verify(h.page, `${SIZES[size].tag} story: ${id}`) });
    await h.page.evaluate("document.getElementById('about-open').click()");
    await sleep(300);
    await verify(h.page, `${SIZES[size].tag} About panel`);
  } finally {
    await h.close();
  }
}

console.log(`${result.states} states checked${result.problems.length ? `; failing: ${result.problems.join(', ')}` : ''}`);
ok &&= result.ok;
console.log(ok ? 'LAYOUT CHECK PASS' : 'LAYOUT CHECK FAIL');
process.exitCode = ok ? 0 : 1;
