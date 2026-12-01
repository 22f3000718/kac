import { SpectralWorker } from '../spectral/client';
import type { Mesh } from '../spectral/mesh';
import { diskMesh } from '../spectral/meshgen/disk';
import { gwwMesh } from '../spectral/meshgen/gww';

interface CaseResult {
  name: string;
  vertices: number;
  krylovDim: number;
  roundTrip: number[];
  worker: number[];
  phases: { assemble: number; order: number; factor: number; lanczos: number };
  median: number;
  medianWorker: number;
  lambda1: number;
}

const GATE_MS = 500;
const RUNS = 11;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

async function runCase(w: SpectralWorker, name: string, mesh: Mesh): Promise<CaseResult> {
  const roundTrip: number[] = [];
  const worker: number[] = [];
  let last: Awaited<ReturnType<SpectralWorker['solve']>> | undefined;
  for (let r = 0; r < RUNS; r++) {
    const t0 = performance.now();
    last = await w.solve(mesh, { nev: 40 });
    const dt = performance.now() - t0;
    if (r === 0) continue;
    roundTrip.push(dt);
    worker.push(last.timings.total);
  }
  if (!last || !last.converged) throw new Error(`${name}: Lanczos did not converge`);
  return {
    name,
    vertices: last.nVertices,
    krylovDim: last.krylovDim,
    roundTrip,
    worker,
    phases: last.timings,
    median: median(roundTrip),
    medianWorker: median(worker),
    lambda1: last.values[0],
  };
}

function render(results: CaseResult[]): string {
  const gate = results[0];
  const ok = gate.median < GATE_MS;
  const rows = results
    .map(
      (r) =>
        `<tr><td style="text-align:left">${r.name}</td><td>${r.vertices}</td><td>${r.krylovDim}</td><td>${r.median.toFixed(1)}</td>` +
        `<td>${r.medianWorker.toFixed(1)}</td><td>${Math.min(...r.roundTrip).toFixed(1)}</td><td>${Math.max(...r.roundTrip).toFixed(1)}</td>` +
        `<td>${r.phases.assemble.toFixed(1)} / ${r.phases.order.toFixed(1)} / ${r.phases.factor.toFixed(1)} / ${r.phases.lanczos.toFixed(1)}</td><td>${r.lambda1.toFixed(6)}</td></tr>`,
    )
    .join('');
  return (
    `<p class="${ok ? 'pass' : 'fail'}">${ok ? 'PASS' : 'FAIL'}: median round trip ${gate.median.toFixed(1)} ms (gate ${GATE_MS} ms)</p>` +
    `<table><tr><th style="text-align:left">case</th><th>vertices</th><th>krylov</th><th>median rt ms</th><th>median worker ms</th>` +
    `<th>min</th><th>max</th><th>assemble / order / factor / lanczos</th><th>lambda_1</th></tr>${rows}</table>` +
    `<p class="dim">${navigator.userAgent}</p>`
  );
}

async function main() {
  const out = document.getElementById('out')!;
  const w = new SpectralWorker();
  try {
    const results = [
      await runCase(w, 'disk, 31 rings (gate)', diskMesh(1, 31)),
      await runCase(w, 'GWW drum A, n = 28', gwwMesh('A', 28)),
    ];
    out.innerHTML = render(results);
    (window as unknown as { __bench: unknown }).__bench = { ok: true, results };
  } catch (err) {
    out.innerHTML = `<p class="fail">${String(err)}</p>`;
    (window as unknown as { __bench: unknown }).__bench = { ok: false, error: String(err) };
  } finally {
    w.terminate();
  }
}

main();
