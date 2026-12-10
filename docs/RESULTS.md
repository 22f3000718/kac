# KAC results

Measured numbers, appended per milestone. Every entry names the test or script that produces it, so it can be
rerun. Machine: Windows 11 laptop, Intel Iris Xe (ANGLE / Direct3D 11), 8 logical cores, Node 24, Chrome 158.
Browser figures come from headless Chrome driven over the DevTools protocol (scripts/*.mjs) on this machine; tap
latencies exclude the audio device's own output latency.

## M1 Spectral core (P1 FEM, shift-invert block Lanczos)

Eigenvalue accuracy against analytic values (tests/rectangle.test.ts, tests/disk.test.ts, tests/gww.test.ts):

| Domain | Mesh | Result |
|---|---|---|
| Rectangle 1.25 x 1 | h = 1/100, 12,726 vertices | modes 1-20 within 0.30% (mode 1: 0.020%) |
| Rectangle 1.25 x 1, convergence | h = 1/40 -> 1/80 | observed order 1.96 to 2.03 for modes 1-20 |
| Unit square | h = 1/100, 10,201 vertices | modes 1-20 within 0.39% |
| Unit disk (structured) | 60 rings, 10,981 vertices | lambda_1..10 within 0.12% of squared Bessel zeros |
| GWW drum A, exact eigenvalues (m^2 + n^2) pi^2 | n = 64 per leg, 14,625 vertices | (2,1) 0.10%, (3,1) 0.24%, (3,2) 0.28%, (4,1) 0.38% |

Isospectrality (tests/gww.test.ts):

| Setup | Gap between drums A and B |
|---|---|
| Shared reference mesh (transplantation holds exactly for P1), n = 32, 3,729 vertices each | worst relative gap over 40 modes 2.0e-15 |
| Independently jittered structured meshes, n = 12 / 24 / 48 | max gap modes 1-20: 0.131% / 0.0126% / 0.0021% |

Speed, ~3k-vertex disk, 40 modes: Node median 255 ms at M1 (271 ms on 2026-12-02 with the machine busy); headless
Chrome median round trip 335 ms at M1, 391 ms on 2026-12-02 under 50-65% background load (npm run bench:browser).

Driscoll (1997) comparison for drum A at leg 2 (n = 64): modes 1-10 differ by 0.08% to 0.20%, the size of the P1
error at this mesh. The reference values in tests/gww.test.ts are as recalled and must be checked against the paper
before they are quoted.

## M2 Audio (modal synthesizer)

From tests/synth.test.ts (rectangle 1.25 x 1, 2,989 vertices, 48 kHz):

| Check | Result |
|---|---|
| Spectral peaks vs f_n = c sqrt(lambda_n), first 15 audible modes | within 0.87 cents |
| Rendered output vs the exact modal sum a_n e^(-sigma_n t) sin(omega_n t) | max difference 9e-14 of the peak |
| Decay rates sigma_n = a + b omega_n^2, each mode alone | within 0.003% |
| Strike on the discrete nodal line of mode (2,1) vs at its antinode | mode (2,1) 85.6 dB lower |
| 20 strikes in 1 s, voice stealing | max jump in steal windows 0.023, Bernstein click bound 0.088 |
| Worst case: hardest stick, coherent bursts | +5.0 dBFS into the limiter, -0.45 dBFS out |
| Realistic play: 110 taps in 30 s, hardest stick | limiter gain reduction 0 dB; output jump 0.70 of the click bound |
| Scaling a shape by k | every f_n divided by k to 8e-16 |

Tap to sound, excluding device output (npm run smoke:audio): median 16.75 ms.

## M3 Visuals (WebGL2)

From npm run check:visual and npm run smoke:visual:

| Check | Result |
|---|---|
| Shader displacement vs CPU, 6,000 vertex samples | max error 1.4e-6 (gate 1e-4) |
| Nodal-line pixels vs the CPU P1 zero set, modes 1-10 on the square | every lit pixel within 0.75 px |
| Rim pass vs the mesh boundary (square, GWW A) | within 0.71 px both ways |
| Visual envelopes vs the audio engine, 60 strikes with steals | worst offset 0.8 ms (one frame is 16.7 ms) |
| Frame rate, 3k-vertex meshes | 145 fps (headless cap), main-thread work p95 0.3 ms |
| Tap to sound with the renderer running | median 16.3 to 16.8 ms |

## M4 Drawing to drum

Size limits, rigorous for every simple outline (src/draw/stroke.ts), with f_1 = c sqrt(lambda_1) and c set so a disk of
radius 1 plays 110 Hz:

- Faber-Krahn: lambda_1 >= pi j01^2 / A. Area A <= 4 pi guarantees f_1 >= 55 Hz. P1 eigenvalues are upper bounds of
  the exact ones, so the computed f_1 obeys the same bound.
- Domain monotonicity with the inscribed disk of radius rho: lambda_1 <= j01^2 / rho^2. rho >= 0.26 guarantees
  f_1 <= 423 Hz; the margin below 440 Hz covers the P1 overestimate on the coarse mesh.
- Drawing scale 180 CSS px per world unit: a disk may be 94 to 720 px across; one drawn 300 px across plays 132 Hz.

Mesher and pipeline (tests/stroke.test.ts, tests/mesher.test.ts):

| Check | Result |
|---|---|
| Fuzz, 1,000 random and adversarial strokes | 0 exceptions; 562 drums, 438 rejections with a reason |
| Every accepted shape, coarse and fine (1,124 meshes) | min angle 26.0 deg, no all-boundary triangles, boundary equals the outline |
| Smallest angle per triangle | 86.4% at 55 deg or more; 0.09% between 25 and 30 deg |
| f_1 of 141 solved accepted drums | 58.9 to 315.2 Hz, never rescaled |

Unstructured meshes from the mesher (tests/unstructured.test.ts):

| Domain | h | Vertices | Result |
|---|---|---|---|
| Unit disk | 0.0758 / 0.0379 / 0.0190 | 674 / 2,605 / 10,274 | lambda_1..6 errors at live size (2,605): 0.05% to 0.27% |
| Unit disk, observed order | | | 2.00 to 2.03 per mode |
| Unit disk, degenerate pairs | | | split (lambda_2, lambda_3): 2.9e-5 / 1.3e-6 / 1.7e-7 |
| GWW A and B, meshed independently | 0.1 / 0.05 / 0.025 | ~460 / ~1,720 / ~6,670 | max gap modes 1-20: 0.25% / 0.049% / 0.012% (observed order ~2.3) |

Progressive solve in the browser (npm run smoke:draw, 10 drawings per run, 52-67% CPU busy from other apps):
stroke end to coarse drum playable, median 134 to 225 ms over five runs; fine mesh swapped in, median 381 to 672 ms.
Swapping does not touch ringing voices (bit-exact test in tests/swap.test.ts).

## M5 Inverse problem (eigenvalue fitting with exact discrete gradients)

Exact discrete derivative dlambda = x^T (dK - lambda dM) x, element by element, chained through the shape
parameterizations (tests/inverseGradient.test.ts):

| Check | Result |
|---|---|
| Invariances (sum of gradients = 0, rotation, dlambda along X = -2 lambda), 12 modes | worst relative violation 3.1e-15 |
| Simple eigenvalues vs central finite differences | relative error 1.4e-9 to 8.7e-9 |
| Cluster sums through an exact degeneracy (structured hex disk) | relative error 8.7e-9 and 1.0e-8 |
| Residual Jacobian through the smooth / polygon parameterization | worst relative error 4.6e-8 / 2.3e-9 |

Searches (Levenberg-Marquardt, coarse ~800-vertex mesh then the live fine mesh; npm run test:slow):

| Test | Result |
|---|---|
| Ellipses, aspect 1.2 to 2, 50 trials from a perturbed near-circle | 49/50 within 2% shape error (modulo rigid motion and reflection); median 0.71%; the miss: aspect 1.98, 16% |
| Smooth random targets, K <= 4, 20 targets, 5 starts each | 18 succeed; 2 failures, both a matched spectrum (residual 4.5e-4) with shape error 3.4% and 4.2%; no local minima |
| Leak audit (tests/mysteryBlind.test.ts): a mystery solve rerun from the spectrum alone (JSON text, fresh module instances) | bit-identical outline, parameters, eigenvalues and residual (game 11: residual 5.1e-5, shape error 0.71%) |

GWW (tests/slow/gww.test.ts). Every search below is aimed at the spectrum of drum B (its first 20 eigenvalues).

- Started near A (each corner moved 3 to 5% of an edge, 4.31% shape error from A), the search settles at A, not at B:
  residual 2.8e-12, 0.0001% from A, 31.78% from B. A satisfies B's spectrum exactly, at the discrete level.
- Control: started near B (5.89% off), it settles at B with residual 4.3e-11, 0.0001% from B.
- These runs use the structured meshes, where transplantation makes A and B exactly isospectral as discrete problems.
  The search mesh is the structured mesh of the unjittered start drum, mapped onto the moving polygon, so the run
  knows which tiling it starts from. The target is B's spectrum at the polish resolution (structured mesh, leg 28).
  The coarse phase corrects its target from the starting shape only, like every other search.
- Blind version, on independent meshes from the mesher, from jittered A, target B's spectrum on a fine structured mesh
  (leg 48):

| Search mesh | Residual | Exact A on a mesh of the same size | Shape error vs A | vs B |
|---|---|---|---|---|
| ~2,600 vertices | 1.09e-3 | 4.28e-3 | 1.88% | 32.0% |
| ~10,000 vertices | 3.15e-4 | 1.17e-3 | 0.41% | 31.7% |

The search fits B's spectrum better than the exact A does on the same mesh, and its distance from A shrinks with the
mesh, as a discretization error should.

Why 20 modes for GWW: singular values of the residual Jacobian at drum A, rigid motions excluded. With 15 modes the
smallest is 7.6e-3 against a largest of 3.9, so a residual of 2e-4 still allowed several percent of shape error (a run
from jittered B stalled 3.3% from B). With 20 modes the smallest is 3.8e-2 against 4.5, five times better determined.
The smooth searches use 15 modes for 13 parameters.

Browser (npm run smoke:mystery, 58-63% CPU busy from other apps): five hidden drums solved in a median of 6.9 s
(max 8.4 s), shape error after reveal 0.40% to 1.46%; the morph ran at the headless frame cap (145 fps) with at most
two frames over 20 ms per solve.

Reliability of npm run smoke:mystery, ten consecutive runs on 2026-12-02 (52-64% CPU busy from other apps): 10/10
pass, and the GWW replay step never timed out. Eight earlier runs that day, made by mistake with different start
seeds, also had no timeout, but one of their solves took 10.45 s (82 iterations), over the 10 s limit. Per hidden drum, solve
times over the ten runs: 8.0-8.9 s, 6.6-8.0 s, 7.9-8.6 s, 6.7-7.4 s, 6.5-6.9 s (slowest 8.87 s, under the 10 s limit);
shape errors after reveal 0.40%, 1.46%, 1.24%, 0.82%, 0.65%, identical in every run. 16 frames over 20 ms in 50
solves. The single GWW timeout seen during M5 has not recurred in 18 runs.

## M6 Spectral investigator (deterministic, no AI at runtime)

Heat-trace estimates of area, perimeter and L^2/(4 pi A) from the first 40 eigenvalues (tests/heatTrace.test.ts).
Each spectrum comes from the app's fine P1 mesh (~2,600 vertices), as the investigator sees it; rectangles were also
run with their exact eigenvalues.

| Set | Worst error: area | perimeter | L^2/(4 pi A) | Within the stated uncertainty |
|---|---|---|---|---|
| Calibration (disk, ellipses 1.5 and 2, square, rectangle 2 x 1, GWW A and B, mystery drums 1-6) | 1.77% | 5.92% | 10.25% | 45/45 |
| Validation (mystery drums 7-14, four K = 4 smooth shapes, ellipses 1.3 and 1.8, rectangle 1.5 x 1, an L-shape) | 1.01% | 4.25% | 7.59% | 51/51 |

Stated uncertainties run 1.0% to 2.2% for area, 3.1% to 7.2% for perimeter, 5.1% to 12.3% for L^2/(4 pi A). The
floors were fixed on the calibration set before the validation set was run.

How the fit was settled:
- Without a correction for the P1 error, the square gives -0.8% area and -3.3% perimeter from its exact eigenvalues,
  but -3.1% and -10.2% from its P1 eigenvalues.
- On the fine meshes the P1 excess is (lambda_h / lambda - 1) / (lambda A / N_v) = 0.0757 to 0.0775 for every mode 1
  to 40 on three rectangles. The estimator removes it; after that, P1 and exact rectangle spectra give the same
  estimates (within 0.06%).
- Windows starting below t = 3 / lambda_40 gave errors of 10% to over 100% with C fitted.

Thresholds (residual_20 = rms relative mismatch of the first 20 eigenvalues against the hidden drum, on a fresh fine
mesh):

| Shape | residual_20 | Shape distance |
|---|---|---|
| Searches that found mystery drums 1-4 (12 runs, 10 good) | 1.6e-4 to 5.7e-4 | 0.3% to 1.5% between the good ones |
| Near miss (drum 1, second start) | 2.2e-3 | 3.2% from the good fit |
| Local minimum (drum 4, second start) | 1.3e-2 | 10.1% from the good fit |
| GWW: candidate A against B's spectrum / candidate B (same mesh as the target, before the reference-mesh fix) | 1.1e-4 / 0 | 31.8% apart |
| GWW: polygon searches from jittered A / jittered B | 1.8e-4 / 6.0e-5 | 31.8% apart; 0.11% from A |
| GWW: smooth near-circle search for B's spectrum | 2.6e-2 | |

So a shape fits when residual_20 < 1e-3, and two shapes are distinct when they differ by more than 10% of their area
after the best alignment.

Verdicts (tests/investigator.test.ts, tests/slow/verdicts.test.ts). The target spectrum of a hidden drum comes from its
reference mesh (fine level, seed 7); every shape is scored on a separate fine mesh (seed 1):

| Case | Result |
|---|---|
| Mystery drums 1-10 (the tuning set), three searches each, from the spectrum alone | "One drum fits" for all 10. 26 of 30 searches fit (residual_20 1.0e-4 to 9.0e-4); fitting outlines within 0.2% to 3.6% of each other; misses at 1.0e-3 to 1.8e-3. Searches 3.4 to 8.1 s each in Node. |
| Same, with searches fitting 15 modes instead of 20 (measured before the reference-mesh change) | Also 10/10, but only 22 of 30 searches fit, and three drums rested on a single fitting search; the investigator fits 20 |
| GWW: B's spectrum, candidates A and B (neutral labels, both orders) | A 8.05e-5, B 1.04e-4: both fit, 31.8% apart: "Several distinct drums fit" |
| Decoy: A's spectrum, candidates A and a rectangle with A's area and perimeter (both orders) | A fits (6.37e-5), the rectangle does not (0.142): "One drum fits" |

No candidate tell. Until this change the target and the scores came from the same mesh, so the candidate that was the
hidden drum scored exactly 0. The table gives residual_20 for ten reference-mesh seeds (seed 7 is the app's):

| Reference seed | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
|---|---|---|---|---|---|---|---|---|---|---|
| GWW: A | 1.67e-4 | 8.63e-5 | 1.38e-4 | 9.14e-5 | 2.29e-4 | 8.05e-5 | 1.18e-4 | 1.24e-4 | 1.43e-4 | 1.16e-4 |
| GWW: B (the hidden drum) | 1.44e-4 | 4.37e-5 | 1.60e-4 | 6.43e-5 | 2.25e-4 | 1.04e-4 | 1.51e-4 | 1.63e-4 | 1.85e-4 | 1.25e-4 |
| Decoy case: A (the hidden drum) | 1.31e-4 | 1.16e-4 | 8.59e-5 | 6.71e-5 | 8.40e-5 | 6.37e-5 | 1.26e-4 | 1.33e-4 | 2.06e-4 | 8.04e-5 |
| Decoy case: rectangle | 0.142 | 0.142 | 0.142 | 0.142 | 0.142 | 0.142 | 0.142 | 0.142 | 0.142 | 0.142 |

- The two GWW candidates are always within a factor 2.
- The hidden drum B scores lower for seeds 2, 3, 5 and 6, A for the other six. The test uses seeds 2 to 6; within
  seeds 7 to 11, A scored lower each time.
- The decoy stays about 1000 times worse.

Held-out check (tests/slow/heldout.test.ts): ten mystery drums with fresh seeds, games 1001 to 1010, never used to tune
anything, run once on 2026-12-02 and recorded as they came out:

| Game | residual_20 of S1, S2, S3 | Verdict | Best fit vs the hidden outline |
|---|---|---|---|
| 1001 | 1.39e-4, 9.59e-5, 2.32e-4 | One drum fits | 0.29% |
| 1002 | 5.12e-4, 5.18e-4, 9.00e-4 | One drum fits | 0.88% |
| 1003 | 1.16e-4, 5.10e-4, 2.68e-4 | One drum fits | 0.15% |
| 1004 | 1.38e-4, 1.45e-4, 1.00e-4 | One drum fits | 0.14% |
| 1005 | 9.94e-5, 8.20e-4, 1.73e-4 | One drum fits | 0.33% |
| 1006 | 7.15e-4, 8.55e-3 (no fit), 2.90e-4 | One drum fits | 0.26% |
| 1007 | 1.86e-4, 1.71e-4, 1.96e-4 | One drum fits | 0.19% |
| 1008 | 1.52e-4, 6.51e-3 (no fit), 1.53e-4 | One drum fits | 0.07% |
| 1009 | 1.74e-4, 5.94e-4, 1.23e-4 | One drum fits | 0.40% |
| 1010 | 1.64e-4, 3.12e-4, 6.02e-3 (no fit) | One drum fits | 1.34% |

10 of 10 "One drum fits"; 27 of 30 searches fit. Fitting outlines within 0.1% to 1.5% of each other. The best fit
(the first fitting search) is 0.07% to 1.34% from the hidden outline, aligned over rotation, translation and
reflection.

Browser (headless Chrome on this laptop):
- npm run smoke:investigator: an investigation of mystery drum #1 (three searches) takes 28.0 s and says "One drum
  fits". Reveal fills in the true values. The GWW pair gives "Several distinct drums fit" with neutral labels, and the
  decoy "One drum fits". No draw-loop errors, and every strike was acknowledged.
- npm run check:network: the production build served statically, every page exercised with fetch, XMLHttpRequest,
  WebSocket, EventSource and sendBeacon stubbed to fail, and workers attached. Zero blocked calls on all seven pages;
  every request (documents, scripts, one favicon) went to the page's own origin. The negative controls are caught: a
  main-thread fetch by the stub, a worker fetch in the request log.
- tests/noNetwork.test.ts: no network API in the source, no Anthropic package in package.json or the lockfile, and the
  27 files of a fresh production build contain neither Anthropic code nor a network API.

## M7 The app (index.html), production build

Browser checks run against the production build served with the deployment's headers, Content-Security-Policy
included (headless Chrome on this laptop). From the last full run (2026-12-02):

| Check | Result |
|---|---|
| npm run smoke:app | first screen "Draw a closed shape"; a drawn drum playable 177 ms after the stroke, fine mesh 420 ms; the first tap rings it and the view tilts; taps land through the tilted camera; presets; GWW pair "Several distinct drums fit"; decoy "One drum fits"; both isospectral drums ring; touch drawing at 375 px, no horizontal overflow in any mode; reduced motion tilts at once; without WebGL the fallback message shows. Investigation time: see below (the 12 s gate failed on this run) |
| npm run check:network | 9 page runs (the app twice, one a full session: draw, investigate, candidates, isospectral), all requests to the page's own origin, 0 blocked API calls, workers watched; both negative controls caught |
| npm run check:visual | GPU against CPU 9.1e-7; nodal pixels within 0.75 px, modes 1-10; rim within 0.71 px |
| smoke:visual / smoke:audio / smoke:draw | 145 fps headless; tap to sound median 16.6 / 17.1 / 16.7 ms; drawn drum playable median 105 ms, fine swap 322 ms |
| smoke:mystery / smoke:investigator | solves median 7.75 s (max 7.92 s); investigator verdicts correct |
| npm run bench:browser | M1 gate: 3k-vertex disk, 40 modes, median 276 ms |

Full investigation in the app (three 20-mode searches in parallel, mystery drum #1 unless noted), against the 12 s
target:

| Run | Time | CPU busy from other apps before it started |
|---|---|---|
| first app smoke, before the 60 fps rendering cap | 14.1 s | not recorded |
| a different drum, after the cap | 11.1 s | not recorded |
| three runs, drum #1 | 11.8 s, 12.4 s, 12.5 s | not recorded |
| smoke:app under the deployment CSP | 12.0 s | 44% |
| full verification run | 14.1 s | 63% |

The target is met in some runs, not reliably. Each search takes about 6.7 s alone in Node: 4 s of it is the fine
polish, 20 iterations of about 130 ms. Three at once on 4 physical cores, with other apps busy, take 11 to 14 s. The
search was not changed to make it faster: that would change results recorded after the held-out run.

First load (npm run first-load: dist/ served with gzip and the deployment headers, empty cache):
- The first screen transfers 13 files, 62.2 kB gzipped: HTML, CSS, the app modules and the drawing worker.
- First frame at 0.65 to 0.73 s unthrottled (median 0.69 s), 0.78 s on Slow 4G (150 ms round trip, 1.6 Mbps).
- Most of it is shader compilation and module evaluation; the HTML arrives in 5 ms (166 ms throttled).
- The whole app (all three modes, their workers, the audio worklet) is 236 kB raw, 87.3 kB gzipped. The share image
  public/og.png (158 kB) is fetched only by link previews.

Share image (npm run og): drums A and B at the same eigenvalue, mode 8, λ = 46.301898 on both structured meshes
(leg 40), rendered from the P1 eigenfunctions.

## M7 UI and visual pass (2026-12-03)

Four phases (render pipeline and material; motion; structure and layout; phone and verification), each committed.
Browser numbers are from headless Chrome 158 on this laptop (Intel Iris Xe, D3D11) against the production build;
other apps kept the machine 33 to 85% busy during these runs, which slowed the solver-bound checks (below).

| Check | Result |
|---|---|
| npm run perf:app, 1440x900, full pipeline (RGBA16F, 4x MSAA, 5-level bloom, ACES) | DPR 1: 60.0 fps rendered, main-thread work per frame median 0.3 ms, tap to sound median 16.9 to 17.6 ms (M3: 16.8 ms). DPR 2 (2880x1800): 59.7 to 60.0 fps at tier 0 in three runs; in two runs under heavy load it rendered 47.8 fps at tier 0, or held 60 fps after stepping down to tier 1 |
| perf:app, long tasks during drawing, tapping and mode switches (first visits included), PerformanceObserver | 0 over 50 ms in the final runs. Two causes were found and removed: building the AudioContext on the first tap (about 300 ms; now built suspended in idle time after the intro) and drum installs from worker messages (53 to 66 ms under load; the float32 rows and shading gradients are now made in the drawing worker and the inscribed circle is computed only when a programmatic strike needs it) |
| perf:app, forced 45 ms frames | tier 1 after 1.4 to 1.7 s, tier 2 (DPR 1, no bloom) after 3.1 to 3.4 s |
| quality.test.ts (frame pacer, simulated displays) | 60.0 rendered fps at 60, 75, 90, 120 and 145 Hz; the old 15 ms cap gave 48 fps at 145 Hz |
| npm run check:layout | 33 states at 1440x900 and 390x844 (every mode and step, math layer on and off, the phone bottom sheet open): no text over text or over a drawn shape, nothing clipped, lowest contrast 4.94:1 (WCAG AA 4.5:1); the three negative controls caught at both sizes |
| smoke:app, LDR fallback (EXT_color_buffer_float hidden) | 8-bit 4x MSAA target, no bloom; a ringing drum reaches luminance 182 to 223 against 6 for the empty stage; no draw errors |
| smoke:app, reduced motion | two intro frames 0.9 s apart are identical, parallax 0; a strike still moves the membrane; control (normal motion): the frames differ |
| npm run check:visual | unchanged: GPU against CPU 9.1e-7, nodal pixels within 0.75 px (the dev pages draw with the same nodal-line code) |
| npm run check:network | all pages pass, the fonts now among the requests; both controls caught |
| npm test / npm run test:slow | 115 tests / 6 slow tests pass |

Size (npm run size: everything reachable from index.html, gzip level 9): 144.1 kB gzipped (322.8 kB raw), including
the two subsetted fonts (Geist Sans 23.4 kB, Geist Mono 19.6 kB, the second loaded only with the math layer). The same
measure at the start of the pass (commit 09ad166, rebuilt): 82.3 kB. Growth 61.8 kB, within the 120 kB budget. The
first screen transfers 14 files, 103.4 to 104.5 kB gzipped; first frame 0.70 to 0.91 s unthrottled, 0.85 to 0.95 s
on Slow 4G.

Solver-bound checks during the pass, all under load (iteration counts and residuals identical to earlier runs; only
the wall time grew): smoke:mystery median 12.8 to 15.3 s against its 10 s gate (7.75 s on an idle machine at M7),
bench:browser 399 to 456 ms (gate 500 ms; 276 ms idle), full investigation in the app 11.7 to 20.8 s against the 12 s
target.

Screenshots: screens-v2/ (the 22 of the earlier set, same names). Clips (npm run clips, WebM VP8 recorded in the page,
with stills): screens-v2/clips/intro.webm, draw-and-ring.webm, strike-both.webm.

## M7 Beginner-friendliness pass (2026-12-09 to 2026-12-10)

**Drawn drums heard back** (tests/slow/drawn.test.ts, Node, recorded without a gate). Six drawn-like blobs (random 2-,
3- and 5-fold wobbles, aspect 0.7 to 1, strokes put through the real stroke pipeline), each investigated as the app
does (three searches, 20 modes, target from a reference mesh):

| Blob | Verdict | Searches fitting | Best residual over 20 modes | Best shape, distance from the drawing |
|---|---|---|---|---|
| 0 | One drum fits | 2 of 3 | 3.9e-4 | 0.7% |
| 1 | No fit found | 0 of 3 | 1.8e-3 | 3.0% |
| 2 | One drum fits | 3 of 3 | 5.9e-4 | 1.5% |
| 3 | One drum fits | 3 of 3 | 4.0e-4 | 5.5% |
| 4 | One drum fits | 3 of 3 | 5.7e-4 | 0.8% |
| 5 | One drum fits | 1 of 3 | 8.7e-4 | 3.1% |

Five of six fit, which is what the story's "Usually, yes." stands on; the sixth came within 3.0% of the shape while its
spectrum missed the 0.1% threshold. The story's reveal follows each run's actual outcome. In the browser checks a
drawing at 1440x900 was found within 0.4% ("Usually, yes."); a smaller drawing at 390x844 came within 5.0% without
passing the threshold, and the story said "Close.".

**Checks** (headless Chrome 158, production build):

| Check | Result |
|---|---|
| npm run smoke:story | the whole story at 1440x900 and 390x844 and again under reduced motion, from the hero to the end card; the reveal's words match the real outcome; the not-star-shaped fallback (a U shape) at both sizes; skipping from each of the nine steps; Back, arrow keys, Escape; returning visitors get no hero; share links (copied, opened, heard back; a broken link handled); the "Sound on?" cue and the blocked-audio hint |
| npm run check:layout | 59 states (the 33 earlier ones, all 12 story steps at both sizes, the About panel): no overlaps, nothing clipped, lowest contrast 4.76:1; negative controls caught |
| npm run check:network, check:visual, smoke:app (functional items), npm test (124) | pass |
| npm run size | 152.5 kB gzipped (347.4 kB raw), 8.4 kB more than after the UI pass (budget 30 kB) |

**Timing under load.** Other apps kept this laptop 54 to 90% busy through these runs, and the timing gates failed with
it: the full investigation 20.3 and 46.6 s (target 12 s), the solver benchmark 566 and 619 ms (gate 500 ms; 276 ms
idle at M7), the first frame 0.95 to 3.1 s (0.70 s idle in the UI pass). The search, the solver and the first-screen
code path are unchanged by this pass apart from 8 kB of first-screen script; these need re-measuring on a quiet machine.
