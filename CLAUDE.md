# KAC: Can You Hear the Shape of a Drum?

## What and why
Browser app: the user draws a closed shape, it becomes a drum membrane, and tapping it plays the physically correct sound from its Laplacian eigenmodes, with a shader showing the vibrating surface and nodal lines. The inverse mode ("hear the shape") reconstructs an unknown drum from its spectrum and shows that the answer is not always unique (Gordon-Webb-Wolpert isospectral drums).

Owner: Akshay, final-year dual-degree student (Data Science, IIT Madras). Built for the Claude Builder Club with the goal of being featured by Anthropic. It must be visually and sonically striking within 5 seconds, and must survive scrutiny from engineers and mathematicians. Correctness of the math is non-negotiable.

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
- [ ] M3 Visuals
- [ ] M4 Drawing to drum
- [ ] M5 Inverse problem
- [ ] M6 Claude layer (optional)
- [ ] M7 Polish and deploy
