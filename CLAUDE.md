# KAC: Can You Hear the Shape of a Drum?

## What and why
Browser app: the user draws a closed shape, it becomes a drum membrane, and tapping it plays the physically correct sound from its Laplacian eigenmodes, with a shader showing the vibrating surface and nodal lines. The inverse mode ("hear the shape") reconstructs an unknown drum from its spectrum and shows that the answer is not always unique (Gordon-Webb-Wolpert isospectral drums).

Owner: Akshay, final-year dual-degree student (Data Science, IIT Madras). Built with Claude Code for the Claude Builder Club, with the goal of being featured by Anthropic. The app itself uses no AI (how it was built: docs/BUILT_WITH_CLAUDE.md). It must be visually and sonically striking within 5 seconds, and must survive scrutiny from engineers and mathematicians. Correctness of the math is non-negotiable.

Full plan, milestones and acceptance tests: @docs/PLAN.md

## Environment rules (Windows)
- All project work lives on the D: drive. The C: drive is nearly full.
- Project root: `D:\dev\kac`. Never create projects, clones, scratch folders or large files on C:.
- npm cache is set to `D:\dev-cache\npm`. Do not install packages globally (`npm i -g`); use local devDependencies and `npx`.
- If any tool wants to download large data (browsers for Playwright, model weights, datasets), put it under `D:\dev` and tell me first.
- Shell may be Git Bash or PowerShell. Use paths that work on Windows.
- Always run tests via npm test, never npx vitest directly (Windows drive-letter bug, see scripts/vitest.mjs).

## Stack
- Vite + TypeScript (strict). Raw WebGL2, no three.js. Web Audio with AudioWorklet.
- Zero external assets: every sound is synthesized, every visual is procedural.
- Heavy numerics run in a Web Worker.
- Tests with Vitest. Numerical code must be testable in Node without a browser.
- A static site: no AI, no API keys, no server code and no network calls at runtime. Enforced by tests/noNetwork.test.ts (source, dependencies, bundle) and npm run check:network (every page, stubbed fetch and XHR, workers watched).

## Code style
- Sparse comments: only where the math is non-obvious, and then cite the equation.
- No long docstrings. No em dashes in code, comments or docs.
- Small modules with clear names. Prefer typed arrays (Float64Array, Int32Array) in numerical code.

## Workflow
- Work one milestone at a time, in order. Do not start the next milestone until the current one's done-when tests pass.
- For numerical code, write the tests against analytic results first, then the implementation, then run the tests and report the actual numbers.
- Never weaken a test tolerance to make it pass without telling me why.
- Commit after each milestone passes, with a message naming the milestone.
- Keep the Status section below updated at the end of each session.

## Status
- [x] M1 Spectral core (2026-12-01). 21 tests pass. Browser gate: headless Chrome 158 median 335 ms (3k-vertex disk, 40 modes). Node median ~255 ms.
  - Solver: P1 FEM, RCM + envelope Cholesky, block (p=3) shift-invert Lanczos with full reorthogonalization. Block size 3 because the hex disk mesh has exactly degenerate pairs.
  - GWW tiles in `src/spectral/meshgen/gww.ts` come from an exhaustive Fano-plane search; it is the only non-congruent embedded pair.
  - Run tests with `npm test` (launcher fixes a Vitest d:\ vs D:\ drive-letter bug on Windows). Browser gate: `npm run bench:browser` or `npm run dev` and open /bench.html.
- [x] M2 Audio (2026-12-01). 39 tests pass. Headless Chrome smoke: tap to sound excluding device output median 16.9 ms (worst 37.8 ms); needs a headed check on real audio hardware.
  - Pure DSP core in `src/audio/dsp/` (synth, limiter, modal tuning, FFT), thin worklet in `src/audio/worklet.ts`, main-thread controller `src/audio/drumAudio.ts`.
  - Strike filter is a raised-cosine contact in time (duration contactMs); pitch is one global constant, f_n = PITCH_C sqrt(lambda_n), so size counts; a disk of radius R_REF = 1 world unit plays A2. pitchScale clamps f_1 to [55, 440] Hz.
  - Click test threshold is Bernstein's bound 2 pi f_max P / fs, with a hard-cut negative control. Strikes arriving in one 128-frame quantum start together and add coherently (worst case for the limiter).
  - `npm run smoke:audio` clicks audio.html in headless Chrome. Keep page redraws cheap: a busy main thread delayed taps by ~500 ms.
- [x] M3 Visuals (2026-12-01). 51 tests pass. GPU checks (npm run check:visual) pass on Intel Iris Xe (headless Chrome, D3D11): readback max |GPU - CPU| 1.4e-6; nodal pixels within 0.75 px of the CPU P1 zero set, modes 1-10 on the square. Smoke (npm run smoke:visual): 145 fps headless, main-thread frame work p95 0.6 ms, tap latency median 16.8 ms with the renderer running. Needs a headed check.
  - Mode texture: RGBA32F, 2048 wide, a vertex owns ceil(nModes/4) texels in one row (417,792 vertices at 40 modes); above that packModes throws.
  - Drawn without indices: each corner carries its triangle's three vertex ids, so the fragment shader gets the three field values (flat) and draws the exact P1 zero set per triangle, at a screen-space distance from barycentric derivatives. Field values below 1e-6 max|phi| count as zero.
  - Visual state (src/visual/voices.ts) mirrors the synth from the same strike events with the DSP formulas (tuneModes, strikeAmplitudes, stealFade); the worklet reports start frame and stolen/dropped voice ids only. Worklet logic lives in src/audio/dsp/engine.ts so Node tests drive it. Visual phase uses omega_n F_VIS / f_1 with F_VIS = 1.75 Hz; envelopes run in real time.
  - Pitch is one global constant (f_n = PITCH_C sqrt(lambda_n)); see the pitch commit.
  - M1 gate measured 482 to 576 ms during this session with the machine 40-50% busy (Node 309 ms vs 255 baseline, solver unchanged); rerun on an idle machine.
  - Corrections (2026-12-02): pitchScale is a check only (exactly 1 for every accepted drum). The rim is its own instanced line pass from the boundary edges; the zero-set shader and p1ZeroSet drop parts made only of boundary vertices. Realistic-play limiter test (30 s, hardest stick): 0 dB gain reduction, output jump 0.70 of the click bound.
- [x] M4 Drawing to drum (2026-12-02). 71 tests pass. /draw.html (npm run smoke:draw, headless Chrome on this laptop, 52-67% CPU busy from other apps): stroke end to coarse drum playable median 134-225 ms, fine swap median 381-672 ms over separate runs.
  - Pipeline in src/draw/stroke.ts:
    - Resample, Chaikin, RDP.
    - Close if the end is within 20-60 px of the start, or cut an overshoot that crosses the start.
    - Merge edges shorter than the fine h, then cut corners under 80 degrees.
    - Size limits are rigorous (Faber-Krahn, inscribed disk); see PLAN.md.
  - Rejection reasons: tiny, open, self-intersecting, too-small, too-large, thin (the mesher's vertex budget is exceeded).
  - Mesher in src/mesh: own CDT, Ruppert refinement and smoothing, with robust-predicates (Unlicense).
    - Fuzz of 1000 strokes: no exceptions, min angle 26.0 degrees.
    - On the unstructured disk the convergence order is 2.00-2.03.
    - GWW meshed independently: max gap over 20 modes 0.25%, 0.049%, 0.012% at h = 0.1, 0.05, 0.025.
  - Progressive solve: separate coarse and fine workers (src/draw/jobs.ts), each warmed up at spawn.
    - A new stroke terminates any busy worker and starts a fresh one.
    - The fine drum takes over the coarse drum's id after its signs are aligned (alignSigns); ringing voices keep their own data, a bit-exact test.
    - The drawing worker uses Lanczos tol 1e-8: the change is below float32 storage precision.
  - Lanczos convergence checks now start at 3 nev, since earlier dense checks cannot succeed.
- [x] M5 Inverse problem (2026-12-02). 79 default tests pass; npm run test:slow runs the statistical suites (about 6 min). Numbers in docs/RESULTS.md.
  - src/inverse:
    - derivative.ts: exact discrete dlambda.
    - smoothShape.ts: radial map X = rho r(theta) e^(i theta).
    - polygonShape.ts: mean value coordinates.
    - residuals.ts: power sums for clusters.
    - search.ts: Levenberg-Marquardt with trust radius, mode and harmonic continuation, and defect correction for the coarse phase.
    - shapeError.ts.
  - Search API: InverseSolver.start(options, inits, onProgress), returning a handle with done and cancel (src/inverse/client.ts). It runs in a worker.
  - /mystery.html: sound-only pad, Solve with a morph, Reveal; GWW mode replays src/mystery/gwwReplay.json (bundled, written by tests/slow/gww.test.ts).
  - Results:
    - Ellipses 49/50 under 2% shape error.
    - Random targets 18/20 with 5 starts (2 matched spectra at 3-4%).
    - GWW from jittered A lands on A and from jittered B on B, with residual 1e-11 on the structured meshes.
    - Browser solve median 6.9 s.
  - smoke:mystery: 10/10 consecutive passes (2026-12-02), no GWW timeout in 18 runs; slowest solve 8.87 s. The draw loop records exceptions in window.__mystery.drawErrors.
  - Leak audit (2026-12-02): every search knows only the target eigenvalues and its start; coarse-phase defect correction uses the starting shape only (the coarseTarget option is gone, GWW included). tests/mysteryBlind.test.ts reruns a mystery solve from the spectrum alone and gets a bit-identical result.
- [x] M6 Deterministic investigator (2026-12-02). 91 default tests pass. No AI at runtime; a first, Claude-powered M6 is archived on branch archive/m6-agent (128abff), never run against the API.
  - src/investigator/investigate.ts:
    - heat-trace estimates (src/inverse/heatTrace.ts, P1 excess removed);
    - three 20-mode searches from near-circle starts;
    - fits when residual_20 < 1e-3 (rms relative over the first 20 eigenvalues, fresh fine mesh);
    - distinct when the aligned area difference is > 10%;
    - verdicts in fixed wording: One drum fits / Several distinct drums fit / No fit found;
    - candidate mode with neutral shuffled labels, and decoyRectangle (drum A's area and perimeter).
  - src/investigator/panel.ts and /mystery.html: investigate, reveal (true area and perimeter), candidates: GWW pair, with a decoy.
  - Target spectrum of a hidden drum: its reference mesh (src/investigator/reference.ts, seed 7); scoring mesh seed 1. No candidate scores exactly 0.
  - Verdicts: mystery drums 1-10 all "One drum fits" (26/30 searches fit; npm run test:slow), GWW "Several distinct drums fit", decoy "One drum fits". Held-out games 1001-1010 (tests/slow/heldout.test.ts, run once, recorded as-is): 10/10 "One drum fits", 27/30 searches fit. Heat-trace validation: worst area 1.01%, perimeter 4.25%, all within the stated uncertainty.
  - No network: tests/noNetwork.test.ts (source, package files, built bundle) and npm run check:network (production build, every page, stubbed fetch/XHR/WebSocket/EventSource/sendBeacon, workers attached, negative controls). GWW replay is bundled (src/mystery/gwwReplay.json).
  - npm run smoke:investigator drives the panel in headless Chrome. The CDP helper (scripts/cdp.mjs) can serve the production build (preview) and listen to protocol events.
- [ ] M7 Polish and deploy as a static site (in progress, 2026-12-02). Built and checked; two items open: the 12 s investigation target is met in some runs only (11.1 to 14.1 s, depending on background load), and the Vercel deployment needs the owner's login.
  - App: index.html + src/app (main.ts shell, drawMode, hearMode, isoMode, camera.ts, drums.ts, sound.ts, pools.ts, support.ts, app.css). Test pages moved to dev/.
  - Browser checks run against the production build by default (scripts/cdp.mjs builds once; KAC_DEV=1 for the dev server), served with the vercel.json headers including CSP connect-src 'none'.
  - New: npm run smoke:app, npm run first-load, npm run og (public/og.png from a real eigenmode). README.md, LICENSE (MIT), THIRD_PARTY_NOTICES.md, vercel.json.
  - COOP/COEP not needed (no SharedArrayBuffer). The app does not need float render targets; only /dev/glcheck does.
  - First screen 62.2 kB gzipped, first frame about 0.7 s; whole app 87.3 kB gzipped.
- [x] UI and visual pass before deploy (four phases, 2026-12-03). Decisions in PLAN.md (M7 UI and visual pass), numbers in RESULTS.md.
  - Phase A done: render pipeline (src/render/post.ts: RGBA16F 4x MSAA target, 5-level bloom, ACES, grain, vignette, dither; LDR MSAA fallback without EXT_color_buffer_float), lacquer material with smooth normals from recovered vertex gradients (src/render/vertexGradients.ts, shading only), spring camera with parallax that is zero top-down, 60 Hz frame pacer and adaptive tiers (src/app/quality.ts). npm run perf:app: 60.0 fps at DPR 1, 59.7 at DPR 2 (Iris Xe, headless), forced slow frames reach tier 2 in 3.4 s.
  - The dev pages and the GPU check still draw straight to the canvas (uOutput 1), so check:visual tests the same nodal-line code.
  - Phase B done: motion tokens (src/app/motion.ts, DOM through motion/mini), View Transitions for mode switches, intro (pebble drum, rim drawn from the first frame, fade-up, mode-1 breathing; "Tap the drum. Or draw your own."), a press on a drum that moves 10 px becomes a stroke, ink with coalesced and predicted events, snap to the smoothed outline (src/app/outline.ts), membrane flood from the stroke start (uFlood), rejection shake and plain-words message, warm-white strike ring (src/render/ring.ts), search afterimages, convergence pulse, reveal trace. Reduced motion: no idle, parallax, afterimages, shake.
  - Phase C done: "Show the math" switch (body.math; class m marks math-layer elements; remembered in localStorage), top bar and bottom action bar, Geist Sans/Mono subsetted (npm run fonts, src/app/fonts), spectrum strip (src/app/strip.ts, src/render/comb.ts; brightness from VisualVoices.drumEnvelopes, the synth's envelope formulas), plain/math investigator panel with match meters, Hear as a 3-step flow with a sound tile and mirror strip, candidate checks moved to the isospectral mode (segmented control; window.__app.iso.check), "Strike both", DOM labels in reserved bands (src/app/labels.ts, fitView in camera.ts).
  - Phase D done: phone layout (bottom sheet with a one-line summary, ctx.sheet), audio built suspended in idle time (the first tap only resumes it), rows and shading gradients made in the drawing worker, lazy inscribed circle, exact pruning in inradius, presses become strokes only after 10 px. New checks: npm run check:layout (33 states, negative controls), perf:app long-task gate, LDR and reduced-motion pixel checks in smoke:app, npm run size, npm run clips. Screens in screens-v2/ (not committed).
- [x] Beginner-friendliness pass (2026-12-09). Decisions in PLAN.md (M7 Beginner-friendliness pass), numbers in RESULTS.md.
  - Hero, one-minute story (src/app/story.ts) driving the modes through DrawApi/HearApi/IsoApi, renamed modes, plain
    wording, first-time captions (ctx.explain), the band (ctx.band, ctx.cue), About dialog, sound cues, share links
    (src/app/share.ts, finishOutline in src/draw/stroke.ts), star-shaped test (src/geom/kernel.ts).
  - New checks: npm run smoke:story; check:layout covers every story step (59 states). Screens in screens-v3/ (not committed).
  - Open: the 12 s investigation target and the solver-bound gates (smoke:mystery, bench) only pass on an idle machine; DPR 2 at tier 0 dropped to 48 fps in one loaded run. Needs a headed check on real hardware.
