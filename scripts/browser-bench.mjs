// Runs bench.html in headless Chrome and prints the M1 solver gate. Usage: npm run bench:browser
import { openPage } from './cdp.mjs';

const page = await openPage('dev/bench.html');
try {
  const result = await page.waitFor('window.__bench');
  if (!result.ok) throw new Error(result.error);
  console.log(await page.evaluate('navigator.userAgent'));
  for (const r of result.results) {
    console.log(`\n${r.name}: ${r.vertices} vertices, krylov dim ${r.krylovDim}, lambda_1 ${r.lambda1.toFixed(6)}`);
    console.log(`  round trip (runs 2-11): ${r.roundTrip.map((x) => x.toFixed(0)).join(' ')} ms`);
    console.log(`  median round trip ${r.median.toFixed(1)} ms, median in-worker ${r.medianWorker.toFixed(1)} ms`);
    console.log(`  last run phases: assemble ${r.phases.assemble.toFixed(1)}, order ${r.phases.order.toFixed(1)}, factor ${r.phases.factor.toFixed(1)}, lanczos ${r.phases.lanczos.toFixed(1)} ms`);
  }
  const gate = result.results[0].median;
  console.log(`\nGATE (median round trip < 500 ms): ${gate < 500 ? 'PASS' : 'FAIL'} at ${gate.toFixed(1)} ms`);
  process.exitCode = gate < 500 ? 0 : 1;
} finally {
  await page.close();
}
