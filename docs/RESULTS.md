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
| GWW, target spectrum of drum B, structured meshes (A and B exactly isospectral at the discrete level) | from jittered A: residual 9.1e-12, 0.0000% from A, 31.8% from B. From jittered B: residual 2.6e-13, 0.0005% from B |
| GWW on independent mesher meshes, from jittered A | ~2,600 vertices: residual 1.1e-3 (exact A scores 4.3e-3), 1.88% from A. ~10,000 vertices: 3.2e-4 (exact A 1.2e-3), 0.41% from A |

Conditioning of the GWW polygon fit at drum A (singular values of the residual Jacobian, rigid motions excluded):
smallest / largest 7.6e-3 / 3.9 with 15 modes, 3.8e-2 / 4.5 with 20 modes. The GWW search uses 20 modes.

Browser (npm run smoke:mystery, 58-63% CPU busy from other apps): five hidden drums solved in a median of 6.9 s
(max 8.4 s), shape error after reveal 0.40% to 1.46%; the morph ran at the headless frame cap (145 fps) with at most
two frames over 20 ms per solve.
