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
Shape parameterized by a Fourier series in the radius, r(θ). Loss on scale-invariant eigenvalue ratios λ_n/λ_1 for the first k modes. Gradients come from the Hadamard shape derivative, with CMA-ES as a fallback. "Mystery drum" game mode.
Done when it recovers a hidden ellipse, and when, given one GWW drum's spectrum, it converges to either member of the pair.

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
