# KAC: Can you hear the shape of a drum?

<!-- Hero GIF slot: replace with a recording of a shape being drawn, tapped, ringing and tilting (docs/hero.gif). -->
![Drums A and B of Gordon, Webb and Wolpert at the same eigenvalue, rendered from KAC's finite-element solution](public/og.png)

**Live:** _link to be added after the first deployment_

Every shape makes its own sound. KAC lets you hear that, and then asks the reverse question, the one it is about: from
the sound alone, can a computer work out the shape? Usually it can. Sometimes no one can, because two different drums
can play exactly the same notes.

You draw any closed shape and it becomes a drum, with the sound and the motion computed in your browser from the
Laplacian eigenmodes of exactly that shape. Then KAC hides a drum, listens to it, and reconstructs its outline from its
spectrum (its notes) alone: an inverse problem solved by fitting eigenvalues with exact gradients. Finally it plays the
Gordon, Webb and Wolpert pair, where the answer is provably no.

A one-minute story walks a first-time visitor through all three, with the visitor's own drawing as the drum that gets
heard back. Then three modes for free play:

- **Hear it back.** A mystery drum you can only hear. The computer estimates its area and perimeter from the spectrum,
  runs three shape searches in parallel, and gives a verdict in fixed words; then Reveal shows the truth. A drawing can
  be shared as a link (the outline travels in the URL fragment, never to a server) and opened as a guess-my-drum
  challenge.
- **Play a drum.** Draw a shape, or start from a preset, and tap it anywhere: each spot sounds a little different, and
  the still (nodal) lines glow. A strip under the drum shows its notes, lit by what is sounding.
- **Two drums, one sound.** The isospectral pair. Strike both and their notes light up in the same places. Two candidate
  checks test given outlines against a hidden drum's spectrum: the pair (both fit) and a decoy rectangle with the same
  area and perimeter (it does not).

The page has two layers: plain sentences and pictures, and a "Show the math" switch that adds every number behind them.

### Related work

Eigendrum (Basel Ashraf, 2026) is a draw-and-hear tool for the forward direction, from a shape to its sound. KAC's own
contribution is the inverse direction: hearing the shape back, with honest verdicts about when that works.

Everything is synthesized and drawn procedurally, and nothing runs on a server. Every number below comes from
[docs/RESULTS.md](docs/RESULTS.md), which names the test or script that produces it.

## The math

### Kac's question

A drum is a membrane fixed along its rim. Its vibration modes solve the Dirichlet eigenproblem

-Δu = λu in Ω, u = 0 on ∂Ω,

and the drum sounds the frequencies f_n = c √λ_n. In 1966 Mark Kac asked whether the spectrum λ_1 ≤ λ_2 ≤ ... determines
the shape Ω. Some things it does determine: the area and the perimeter, through Weyl's law and the heat trace. In 1992
Gordon, Webb and Wolpert showed that it does not determine the shape in general, with two different polygons that have
the same spectrum.

### Drums as finite elements

KAC solves the eigenproblem with linear (P1) finite elements on a triangle mesh, giving the generalized eigenproblem
Kx = λMx. It uses shift-invert block Lanczos with a sparse Cholesky factorization and returns the lowest 40 pairs.

Finite elements rather than a square grid: a grid staircases diagonal edges, and the isospectral pair, built from right
isosceles triangles, would no longer be isospectral. The same mesh drives the solver, the sound and the shader.

Accuracy against analytic spectra (RESULTS.md, M1 and M4):

| Domain | Mesh | Result |
|---|---|---|
| Rectangle 1.25 x 1 | 12,726 vertices | modes 1-20 within 0.30% |
| Rectangle, refinement h = 1/40 to 1/80 | | observed order 1.96 to 2.03 (P1 theory: 2) |
| Unit disk, structured | 10,981 vertices | λ_1..10 within 0.12% of squared Bessel zeros |
| Unit disk, from KAC's own mesher | 2,605 vertices | λ_1..6 within 0.05% to 0.27%; order 2.00 to 2.03 |

Drawn shapes are meshed by KAC's own constrained Delaunay mesher with Ruppert refinement. Over a fuzz of 1,000 random
and adversarial strokes it never threw, and every accepted drum had a minimum angle of 26.0 degrees (RESULTS.md, M4).

Speed: a 3,000-vertex disk with 40 modes solves in a median 335 ms in Chrome on a laptop (RESULTS.md, M1). A drawn shape
is playable a median 134 to 225 ms after the stroke ends, on a coarse mesh, and the fine mesh replaces it a median 381 to
672 ms after the stroke (RESULTS.md, M4).

### Sound, and why size is limited

One global constant sets the pitch, f_n = c √λ_n, with c chosen so that a disk of radius 1 world unit (180 CSS px) plays
A2, 110 Hz. A bigger drum plays lower. The audible range 55 to 440 Hz is enforced by limiting the drawn size, with
bounds that hold for every shape (RESULTS.md, M4):

- **Faber-Krahn:** λ_1 ≥ π j_01² / A. Area A ≤ 4π guarantees f_1 ≥ 55 Hz. P1 eigenvalues are upper bounds of the exact
  ones, so the computed f_1 obeys the same bound.
- **Domain monotonicity with the inscribed disk** of radius ρ: λ_1 ≤ j_01² / ρ². ρ ≥ 0.26 guarantees f_1 ≤ 423 Hz,
  leaving a 4% margin below 440 Hz for the P1 overestimate.

A disk may therefore be drawn 94 to 720 px across. The synthesizer reproduces the predicted frequencies within 0.87 cents
(RESULTS.md, M2).

### The isospectral drums

The GWW drums A and B are built from seven right isosceles triangles each. Their isospectrality follows from
transplantation: an eigenfunction of A, cut into triangles and recombined with signs, is an eigenfunction of B.

- **On matching meshes:** the transplantation also holds for P1 elements, so the two discrete spectra agree to rounding
  error, 2.0e-15 over 40 modes (RESULTS.md, M1).
- **On meshes made independently** by the mesher, the two spectra differ only by discretization error, and the gap
  closes as the mesh is refined: 0.25%, 0.049%, 0.012% at h = 0.1, 0.05, 0.025 (RESULTS.md, M4).

### Hearing the shape

The inverse problem is a least-squares fit of eigenvalues. KAC fits (λ_n - t_n)/t_n over the first 15 to 20 modes by
Levenberg-Marquardt, with continuation in modes and in shape detail. The shape is either a smooth radial function
r(θ) = r0 exp(Σ a_k cos kθ + b_k sin kθ) or a free polygon.

**Gradients.** In the continuum, Hadamard's formula gives dλ = -∫ (∂u/∂n)² (V·n) ds for a boundary moving with
velocity V. KAC uses the exact derivative of the discrete eigenvalue instead, dλ = xᵀ(dK - λ dM)x, element by element:
P1 normal derivatives are only O(h) accurate, while the discrete derivative is exact for the eigenvalue being fitted. It
matches central finite differences to 1.4e-9 to 1e-8, and to 4.6e-8 or better through the shape maps (RESULTS.md, M5).

Results (RESULTS.md, M5 and M6):

| Test | Result |
|---|---|
| Ellipses, aspect 1.2 to 2, 50 trials from a perturbed near-circle | 49/50 within 2% shape error; median 0.71% |
| Smooth random shapes, 20 targets, five starts each | 18 succeed; both failures matched the spectrum with a shape 3.4% and 4.2% off |
| GWW: a search aimed at B's spectrum, started near A | settles at A, not B, with residual 2.8e-12: A satisfies B's spectrum exactly |
| The same, blind, on independent meshes | 1.88% from A at 2,600 vertices, 0.41% at 10,000: the gap is discretization and shrinks with the mesh |
| Investigator, held-out: 10 fresh hidden drums, run once and recorded as is | 10/10 "One drum fits"; 27 of 30 searches fit; best fit 0.07% to 1.34% from the hidden outline |
| Investigator, candidates | GWW pair: both fit, 31.8% apart, "Several distinct drums fit"; a decoy rectangle with drum A's area and perimeter: rejected (0.142 against about 1e-4) |

The investigator's verdicts use fixed words and thresholds measured beforehand:
- a shape fits when the rms relative mismatch of its first 20 eigenvalues is below 1e-3;
- two shapes are distinct when they differ by more than 10% of their area after the best rotation, translation and
  reflection.

"One drum fits" means every fitting search agreed. That is evidence, not proof of uniqueness.

### Area and perimeter from the spectrum

The heat trace Z(t) = Σ exp(-λ_n t) behaves like A/(4πt) - L/(8√(πt)) + C for small t. With only 40 eigenvalues, KAC
compares like with like: the truncated sum against the same three-term density integrated up to λ_40, which stays
linear in A, L and C.

P1 eigenvalues run high by a measured c λ A/N_v, with c = 0.0757 to 0.0775 for every mode 1 to 40 on rectangles, and
this excess is removed first. On shapes never used for calibration, the worst errors are 1.01% in area and 4.25% in
perimeter, and all 51 estimates lie within their stated uncertainties (RESULTS.md, M6).

### Known limits

- **An ideal membrane.** No air loading, no bending stiffness, no tension change with amplitude. A real drumhead
  sounds different.
- **P1 error grows with the mode number.** Discrete eigenvalues exceed the exact ones by a relative 0.077 λ A/N_v on
  these meshes (RESULTS.md, M6). With Weyl's law, λ_n A ≈ 4πn, that is about 0.75% at mode 20 and 1.5% at mode 40 on
  the 2,600-vertex live mesh. The spectra the investigator compares all carry the same bias.
- **Corners sharper than 80 degrees are cut at mesh scale.** Refinement needs it to terminate. The solved drum is then
  the truncated outline, a change of domain of size about h^(2π/θ) in λ, not a discretization error.
- **The inverse search can show that a shape fits, never that it is the only one.** Two of 20 random targets were matched
  (search residual 4.5e-4) by shapes 3.4% and 4.2% away (RESULTS.md, M5).
- **Timing depends on the machine's load.** The full investigation (three searches in parallel) was targeted at 12 s on
  the development laptop (Intel Iris Xe, 4 cores). Measured in headless Chrome: 11.1 to 12.5 s with the machine
  otherwise quiet, 12.5 to 20.8 s with other apps keeping it 33 to 85% busy. A single solver run (the 3,000-vertex
  benchmark) took 276 ms idle and 399 to 456 ms loaded (RESULTS.md, M7 and the UI pass).
- **Sound on iPhones and iPads.** iOS mutes web audio when the ring/silent switch is set to silent, even with the volume
  up. The page shows a hint when audio does not start after a tap; flipping the switch (or using headphones) fixes it.

## How it was built

KAC was built with Claude, not powered by it. Decided by Akshay; a Claude chat planned and reviewed each milestone; Claude
Code wrote the code, the tests and the documents. The app itself uses no AI. The workflow, and an honest list of what
went wrong and how it was caught, is in [docs/BUILT_WITH_CLAUDE.md](docs/BUILT_WITH_CLAUDE.md).

## Run it locally

Node 24 and a recent Chrome, Edge, Firefox or Safari (WebGL2 and AudioWorklet).

```
npm install
npm run dev          # then open http://localhost:5173/
npm run build        # static site in dist/
```

Developer and test pages live under `/dev/`: bench, audio, glcheck, visual, draw and mystery.

## Tests

```
npm test             # about 100 unit and numerical tests (Vitest, Node)
npm run test:slow    # statistical suites: 50 ellipses, random targets, GWW, investigator verdicts, held-out (minutes)
```

Browser checks drive the production build in headless Chrome (installed Chrome; nothing is downloaded):

| Command | Checks |
|---|---|
| `npm run smoke:app` | the app: all three modes, the investigation time, touch at 375 px, the math layer, the LDR fallback and reduced motion (checked on pixels), the no-WebGL fallback |
| `npm run perf:app` | 60 fps with the full render pipeline at 1440x900, frame work, tap-to-sound latency, no long task over 50 ms while drawing, tapping or switching modes, adaptive quality under forced slow frames |
| `npm run smoke:story` | the story end to end at 1440x900 and 390x844 (the reveal's words checked against the real outcome), the not-star-shaped fallback, skipping from every step, keys, share links, the sound cues, and the story under reduced motion |
| `npm run check:layout` | 59 states at 1440x900 and 390x844, every story step included: no text over text or over a drawn shape, nothing clipped, WCAG AA contrast; negative controls must be caught |
| `npm run check:network` | no network calls on any page: fetch, XHR, WebSocket, EventSource and sendBeacon stubbed, workers watched |
| `npm run check:visual` | GPU displacement against the CPU (1.4e-6) and nodal lines within 0.75 px of the P1 zero set |
| `npm run smoke:visual`, `smoke:audio`, `smoke:draw`, `smoke:mystery`, `smoke:investigator` | frame rate, tap-to-sound latency, drawing, solving |
| `npm run bench:browser` | the solver benchmark |
| `npm run first-load` | first-screen transfer and time to the first frame |
| `npm run size` | the whole app as served, raw and gzipped |
| `npm run screens -- <dir>`, `npm run clips -- <dir>` | the screenshot set and three short clips (WebM, recorded in the page) |

On Windows, run tests through `npm test`: a launcher works around a Vitest drive-letter bug.

## Deploy

A static site: `npm run build`, then serve `dist/`. [vercel.json](vercel.json) sets the build and long-lived caching
for hashed assets. It also sets a Content-Security-Policy with `connect-src 'none'`, so even the browser would refuse
a network call. Set `SITE_URL` at build time for an absolute og:image URL; `VITE_REPO_URL` overrides the source link (by default https://github.com/22f3000718/kac) shown from
the footer. `npm run og` re-renders the share image from a real eigenmode.

The app needs no cross-origin isolation (COOP/COEP): it uses no SharedArrayBuffer, no Atomics and no high-resolution
timers.

## License

MIT, see [LICENSE](LICENSE). Third-party code: robust-predicates (The Unlicense, public domain), see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
