# KAC build plan

## Core decision: P1 FEM, not finite differences
Solve the Dirichlet eigenproblem -Δu = λu on the drawn domain with linear finite elements on a triangle mesh, giving the generalized eigenproblem Kx = λMx. A square FD grid staircases diagonal boundaries, so the GWW isospectral pair (built from right isosceles triangles) would not come out isospectral and the headline demo would fail. The same mesh drives the solver, the shader displacement and the audio, since eigenvectors live on mesh vertices.

## Physics and math reference
- Mode frequencies: f_n = c * sqrt(λ_n), one global constant c, so a bigger drum plays lower. c puts a disk of radius R_ref = 1 world unit on A2 (110 Hz). Frequencies are never rescaled: the pitch range is enforced by limiting drawn size, so pitchScale is exactly 1 for every accepted drum.
- Drawing scale: 180 CSS px per world unit (PX_PER_UNIT in src/draw/stroke.ts). A disk drawn 300 px across has radius 0.833 and f_1 = 132 Hz.
- Size limits, rigorous for every shape:
  - Area A <= 4π world units² guarantees f_1 >= 55 Hz (Faber-Krahn: λ_1 >= π j01²/A; P1 eigenvalues are upper bounds, so the computed f_1 obeys it too).
  - Inradius ρ >= 0.26 guarantees f_1 <= 423 Hz (domain monotonicity with the inscribed disk: λ_1 <= j01²/ρ²). The 4% margin below 440 Hz covers the P1 overestimate on the coarse mesh.
  - For a disk this allows diameters from 94 to 720 px.
- Strike response: amplitude of mode n ∝ φ_n(strike point) times a strike-width filter.
- Damping rises with frequency (for example σ_n = a + b·ω_n²).
- Weyl's law: N(λ) ≈ Aλ/(4π) - L√λ/(4π). Lets you estimate area A and perimeter L from a spectrum.
- Disk benchmark: λ ∝ j² for Bessel zeros j = 2.405, 3.832, 5.136 (unit radius).
- Rectangle a×b benchmark: λ = π²(m²/a² + n²/b²).
- Hadamard shape derivative: dλ = -∫_∂Ω (∂u/∂n)² (V·n) ds, for normalized u.

## Milestones

### M1 Spectral core
Mesh generators (rectangle, disk, GWW pair), stiffness/mass assembly, shift-invert Lanczos with sparse Cholesky, lowest ~40 eigenpairs, Web Worker wrapper.
Done when:
- Rectangle eigenvalues within 0.5% of analytic.
- Disk first three eigenvalues match Bessel zeros within 0.5%.
- GWW pair spectra match each other within ~1% for the first 20 modes.
- ~3k-vertex mesh solves in under 500 ms.
Fallback if sparse Cholesky is too slow: LOBPCG.

### M2 Audio
AudioWorklet modal synthesizer: decaying sinusoids per mode, strike-position amplitudes, frequency-dependent damping, amplitude ramps (no clicks), cap on active voices.
Done when striking near a nodal line audibly removes that mode, and repeated fast taps never click or clip.

### M3 Visuals
Eigenvectors packed into a float texture. Vertex shader sums modes with decay values taken from the AudioContext clock, so picture and sound stay in sync. Fragment shader renders glowing nodal lines.
Done when motion stays locked to the sound and the frame rate holds at 60 fps.

### M4 Drawing to drum
Stroke capture, then smoothing, simplification, a self-intersection check and a quality triangulation (enforce a minimum angle so thin slivers can't wreck the eigenvalues), then the solve.
Done when a rough hand-drawn shape rings within about 1 second, and tiny, spiky or open strokes get a clear rejection, not a crash.
Also:
- Rerun the GWW independent-mesh convergence test with the real unstructured mesher, and rerun the disk split test on an unstructured disk.
- Vertex cap: drawn shapes get meshed at no more than ~3k vertices for live play. The 3k gate already reaches 469 ms on its slowest run, so there is no headroom.

Decisions taken in M4:
- Mesher (src/mesh):
  - Own incremental constrained Delaunay triangulation (Bowyer-Watson), followed by Ruppert refinement and smart Laplacian smoothing with Delaunay flips.
  - Exact predicates come from robust-predicates (Unlicense, public domain).
  - A batch CDT library could not do the refinement, which inserts one point at a time and reacts to encroached boundary segments.
- Mesh targets: about 700 vertices for the coarse mesh (playable at once) and about 2600 for the fine one (at most 3000).
- Corners sharper than 80 degrees are cut at the mesh spacing h.
  - With a 25-degree minimum angle, an all-boundary triangle is forced only below 50 degrees: the triangles at a corner of angle theta split it into pieces of at least 25 degrees, so a corner under 50 degrees holds a single triangle, whose other two vertices lie on the two boundary edges.
  - The cut is set at 80 degrees because Ruppert refinement has trouble near 60 degrees: its termination proof needs input angles of at least 60 degrees, and corners just above that made the two segments meeting there keep splitting each other (fuzz case #813 at 61, 64 and 72 degrees never finished).
- Cutting a tip changes the continuous domain at mesh scale: the drum that is solved is the truncated outline. Near a corner of angle theta the eigenfunctions vanish like r^(pi/theta), so removing a tip of size h moves lambda by about h^(2 pi/theta) (h^4.5 or less here), but it is a change of domain, not of discretization.
- Exact polygons (GWW) may instead keep the tip as one triangle with all three vertices on the boundary. That triangle carries no free vertex, so the FEM problem is the same as on the truncated domain; this equivalence is about the discrete problem only.

### M5 Inverse problem
Find a drum from its spectrum by least squares on eigenvalues, with exact discrete gradients.

Gradients:
- Exact discrete eigenvalue derivative, dλ = xᵀ(dK - λ dM)x with M-normalized x, from element-level derivatives of K and M with respect to vertex coordinates, chained through a mesh deformation map from shape parameters to vertex positions.
- Mesh topology is fixed during a search; remesh only if quality drops below the M4 minimum angle.
- Hadamard's boundary formula stays in the README as the continuous picture. The implementation uses the discrete version: P1 normal derivatives are only O(h) accurate, while the discrete derivative is exact for the discrete eigenvalue that is being fitted.
- Degenerate and near-degenerate clusters use cluster-symmetric quantities (power sums of the cluster), so the loss stays differentiable. A search never starts at an exactly symmetric shape.

Parameterizations:
- Smooth: r(θ) = r0 exp(Σ_{k<=K} a_k cos kθ + b_k sin kθ), K around 6. Used for the mystery drum game.
- Polygon: free vertex positions. Used for the GWW demonstration.

Fit:
- Residuals (λ_n - t_n)/t_n on the first 10 to 15 modes, absolute eigenvalues with r0 free (size counts, so the target carries the area).
- Levenberg-Marquardt with the Jacobian from the discrete derivatives, with multi-start support.
- Searches run on a coarse mesh (~800 vertices); the final polish runs on the live fine mesh.
- Clean API (start a search with parameters and an initial shape, stream progress events with intermediate shapes, cancel) so M6 can drive it.

Done when:
- Gradient check: discrete derivatives vs central finite differences, relative error < 1e-5 for simple eigenvalues and for cluster sums.
- Ellipses: aspect 1.2 to 2, random orientation, started from a slightly perturbed near-circle. Success in >= 95% of 50 trials. Shape error (symmetric-difference area / area, minimized over rotation, translation and reflection, since the spectrum cannot see those) < 2%.
- Smooth random targets (K <= 4, moderate amplitude): report the success rate with 5 multi-starts. Classify every failure as a local minimum (spectral residual still high) or a matched spectrum with a different shape (residual small, shape error large). Report, claim nothing about uniqueness.
- GWW, polygon parameterization, target = drum B's spectrum: started from drum A with vertices jittered 3 to 5% of an edge length, the search converges to A (modulo rigid motion) with spectral residual at discretization level; started from jittered B, it converges to B. Both runs recorded for replay.
- Browser on the laptop: a mystery-drum solve finishes in < 10 s, with the shape morph animating at 60 fps from worker progress events.
- /mystery.html: tap a hidden drum (sound only), press Solve, watch the shape morph, then reveal the true outline overlaid. A second mode plays the GWW demonstration.

Decisions taken in M5:
- **Smooth map.** The smooth parameterization deforms the mesh radially, X = ρ r(θ) e^{iθ}. It is linear in ρ, so it is always invertible for remeshing, and smooth in the parameters. A harmonic extension (ρ^k terms) was tried first; it stops being monotone for larger high harmonics and broke the pull-back.
- **Polygon map.** The polygon parameterization moves the mesh by mean value coordinates on the reference polygon. Rigid motions get an explicit damping penalty, since they are exact null directions.
- **Levenberg-Marquardt.** Trust radius of 8% of the drum size and at most 0.6 of a typical element edge, enforced by raising the damping, not by cutting the step. The damping diagonal is floored at 1e-3 for the smooth parameterization, because its k = 1 terms are a translation to first order.
- **Coarse phase.**
  - Mode continuation: 4 modes, then 8, then all.
  - Defect correction: the coarse target is t_n λ_coarse/λ_fine, measured once on the starting shape. Without it the coarse search bends the shape to absorb its own discretization error (GWW corners moved by 0.13 to 0.2).
  - Inputs of every search: the target eigenvalues t_n and the start; the correction is computed from the starting shape and t_n only (src/inverse/search.ts, correctCoarseTarget). There is no option to pass anything else about the drum to find. The mystery page sends the solver worker the spectrum and a start built from it (src/mystery/request.ts), and frames the answer panel from the spectrum. tests/mysteryBlind.test.ts reruns a mystery solve from the spectrum alone, as JSON text in fresh module instances, and gets a bit-identical result.
- **Mode counts.** The smooth fit uses 15 modes (13 parameters).
- **GWW demonstration.**
  - It uses 20 modes. With 15, the smallest non-rigid singular value of the Jacobian at drum A is 7.6e-3 against a largest of 3.9, so a residual of 2e-4 allowed several percent of shape error; with 20 it is 3.8e-2.
  - It runs on the structured GWW meshes, where the two drums are exactly isospectral at the discrete level. The target is B's spectrum on its structured mesh at the polish resolution; the coarse phase uses the same defect correction as every search. The search then converges to A or B with a residual near 1e-11.
  - What the structured run knows: its start (A or B with jittered corners, by design) and the structured mesh of the unjittered start drum, mapped onto the moving polygon. It shows that A satisfies B's spectrum exactly; it does not discover A blind.
  - The blind version runs on independent mesher meshes, with no knowledge of A or B beyond the jittered start, and reaches the discretization level (1.88% from A at 2.6k vertices, 0.41% at 10k).

### M6 Claude layer (optional)
The app must work fully without an API key. Claude's job is the reasoning around the search, not the search itself:
- Use Weyl's law to estimate area and perimeter, and pick starting shapes.
- Run several searches from different starting points.
- Detect when runs reach different shapes with the same spectrum, and explain the non-uniqueness.
- Narrate the process.
Build: tool calls into the solver, a serverless proxy for the API key, and recorded runs that the public demo replays.

### M7 Polish and deploy
UI, presets (square, disk, GWW pair, guitar body, star), visual identity, README with the math, deploy, demo video.

## Cut order if time runs short
M6, then mic input, then extra presets. Never cut the isospectral demo.

## Demo video (about 75 s)
1. 0 to 5 s: draw a blob, tap it, and it rings and glows.
2. Strike at different points and the timbre changes.
3. The GWW pair: two different shapes that sound identical.
4. Mystery drum: the shape is reconstructed from its sound alone.
5. Claude's reasoning: two valid answers, and why both are right.

## Known limits (state them honestly in the README)
- Linear FEM has an O(h²) eigenvalue error, and the error grows for higher modes.
- An ideal membrane, not a real drumhead (no air loading, no stiffness).
- Driscoll (1997) reference values must be verified against the paper before appearing in the README.
