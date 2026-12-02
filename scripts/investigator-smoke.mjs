// Drives the investigator on mystery.html in headless Chrome: an investigation of hidden drum #1 (three searches,
// verdict, reveal with the true area and perimeter), then the two candidate checks (GWW pair, decoy) with taps on
// the candidates. Usage: npm run smoke:investigator [-- screenshot-dir]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openPage, sleep } from './cdp.mjs';

const shots = process.argv[2];
const page = await openPage('dev/mystery.html?seed=1&order=1', ['--autoplay-policy=no-user-gesture-required', '--window-size=1500,1000', '--ignore-gpu-blocklist']);
let ok = true;
const check = (cond, what) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`);
  ok &&= !!cond;
};
try {
  await page.waitFor('window.__mystery.ready || window.__mystery.error', 60_000);
  const err = await page.evaluate('window.__mystery.error');
  if (err) throw new Error(err);
  await page.waitFor('window.__mystery.hiddenReady', 60_000);
  const click = (id) => page.evaluate(`document.getElementById('${id}').click()`);
  const shot = async (name) => shots && writeFileSync(join(shots, name), Buffer.from((await page.call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  const inv = () => page.evaluate('window.__mystery.investigation');
  const panelText = () => page.evaluate("document.getElementById('inv').innerText");
  const rect = await page.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const tap = async (fx, fy) => {
    const x = rect.x + rect.w * fx, y = rect.y + rect.h * fy;
    await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await page.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await page.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const waitDone = (kind, ms) => page.waitFor(`window.__mystery.investigation && window.__mystery.investigation.kind === '${kind}' && window.__mystery.investigation.done`, ms);

  // Mystery drum #1 from its spectrum.
  await click('investigate');
  await sleep(300);
  await sleep(4000);
  await shot('investigator-searching.png');
  await waitDone('mystery', 240_000);
  let s = await inv();
  check(s.verdict === 'one' && !s.error, `mystery #1: verdict ${s.verdict}, searches fitting ${JSON.stringify(s.fits)}, ${(s.ms / 1000).toFixed(1)} s`);
  let txt = await panelText();
  check(txt.includes('One drum fits') && txt.includes('after reveal'), 'panel shows the verdict in fixed wording and hides the true values');
  for (let i = 0; i < 3; i++) await tap(0.72 + 0.04 * i, 0.5);
  await click('reveal');
  await sleep(500);
  txt = await panelText();
  check(!txt.includes('after reveal'), 'reveal fills in the true area, perimeter and L^2/(4 pi A)');
  await shot('investigator-mystery.png');

  // GWW pair: hidden drum B, candidates A and B.
  await click('cand-gww');
  await sleep(300);
  await waitDone('gww', 120_000);
  s = await inv();
  check(s.verdict === 'several' && s.fits.every(Boolean) && s.fits.length === 2, `GWW pair: verdict ${s.verdict}, fits ${JSON.stringify(s.fits)}`);
  txt = await panelText();
  check(txt.includes('Several distinct drums fit') && !/drum A|drum B/.test(txt), 'panel says "Several distinct drums fit" and names candidates neutrally');
  await tap(0.62, 0.45);
  await tap(0.88, 0.5);
  await click('reveal');
  await sleep(500);
  check((await panelText()).includes('this is the hidden drum'), 'reveal marks the hidden candidate');
  await shot('investigator-gww.png');

  // Decoy: hidden drum A, candidates A and a rectangle with A's area and perimeter.
  await click('cand-decoy');
  await sleep(300);
  await waitDone('decoy', 120_000);
  s = await inv();
  check(s.verdict === 'one' && s.fits.filter(Boolean).length === 1, `decoy: verdict ${s.verdict}, fits ${JSON.stringify(s.fits)}`);
  await shot('investigator-decoy.png');

  await sleep(800);
  const st = await page.evaluate('({ drawErrors: window.__mystery.drawErrors, sent: window.__mystery.sent, taps: window.__mystery.taps.length })');
  check(st.drawErrors.length === 0, `draw loop errors ${st.drawErrors.length}${st.drawErrors.length ? `: ${st.drawErrors[0]}` : ''}`);
  check(st.sent >= 4 && st.taps === st.sent, `strikes ${st.sent} sent, ${st.taps} acknowledged`);
} finally {
  await page.close();
}
console.log(ok ? 'SMOKE PASS' : 'SMOKE FAIL');
process.exitCode = ok ? 0 : 1;
