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
- Clean API (start a search with parameters and an initial shape, stream progress events with intermediate shapes, cancel) so the M6 investigator can drive it.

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

### M6 Spectral investigator (deterministic)
The project is built with Claude Code; the app itself uses no AI, no API key and no network at runtime. The investigator is plain code around the M5 search.

From a spectrum alone (/mystery.html, "investigate"):
- Estimate area, perimeter and L²/(4πA) from the heat trace Z(t) = Σ exp(-λ_n t) ~ A/(4πt) - L/(8√(πt)) + C, with uncertainties whose accuracy is measured on known shapes. True values appear after Reveal.
- Run several searches (InverseSolver) from different starts and show each result.
- Compare what they found and give a verdict in fixed wording: "One drum fits", "Several distinct drums fit" or "No fit found".

Candidate mode: given a target spectrum and candidate outlines (neutral labels, random order), report which fit. Cases: GWW (both fit) and a decoy (drum A fits, the decoy does not).

Done when:
- Verdict tests on the 10 mystery drums, GWW and the decoy all give the correct verdict.
- A test asserts that no network requests happen on any page (fetch and XHR stubbed, failing on any call).
- No @anthropic-ai package in package.json or the bundle.
- The existing tests and browser checks still pass.

Decisions taken in M6:
- **Heat trace.**
  - The fit compares like with like: the truncated sum Σ_{n<N} e^{-λ_n t} + ½ e^{-λ_N t} against the Weyl density integrated up to λ_N, A(1 - e^{-λ_N t})/(4πt) - L erf(√(λ_N t))/(8√(πt)) + C, still linear in (A, L, C).
  - Windows t ∈ [3, 20], [4, 30], [5, 40], [3, 40] / λ_N, C fitted. Below 3/λ_N the discreteness of the staircase at the cutoff dominates (errors of 10 to 100%).
  - P1 eigenvalues exceed the exact ones by c λ A/N_v with c = 0.0757 to 0.0775 for every mode 1 to 40 on rectangles; the excess is removed before the fit (every spectrum here comes from the app's fine meshes, N_v ≈ 2600). This uses no information about the drum.
  - Value: median over the windows. Uncertainty: half their spread plus a floor (1% area, 3% perimeter, 5% L²/(4πA)), fixed on calibration shapes before the validation shapes were run.
- **Thresholds**, from searches on mystery drums and the GWW candidates:
  - A shape fits when the rms relative mismatch of its first 20 eigenvalues (on a fresh fine mesh) is below 1e-3. Good fits measured 6e-5 to 5.7e-4, a near miss 2.2e-3, local minima 1.3e-2 and above.
  - Two shapes are distinct when they differ by more than 10% of their area after the best rotation, translation and reflection.
- **Verdict.** Fitting outlines are grouped: each joins the first group whose first member is within 10%. No group: "No fit found"; one: "One drum fits"; two or more: "Several distinct drums fit". The wording never claims uniqueness: "One drum fits" comes with a fixed note that agreement is evidence, not proof.
- **Searches.**
  - Three starts: near-circles with 2%, 8% and 8% random harmonics.
  - Each search fits 20 modes, the ones the verdict judges. On the ten mystery drums 26 of 30 searches then fit, against 22 of 30 with 15 modes.
- **Candidates.**
  - Two independent fine meshes per drum. The hidden drum's target spectrum comes from its reference mesh (seed 7). Every scored shape (search results, candidates) is solved on a scoring mesh (seed 1) and judged by the same threshold. No candidate can then match the target exactly, not even the hidden drum itself. Over ten reference seeds the two GWW candidates stay within a factor 2 of each other, and which one scores lower varies (docs/RESULTS.md).
  - The decoy is a rectangle with drum A's area and perimeter, so the first two heat-trace terms cannot tell them apart.
  - Labels are "candidate 1", "candidate 2" after a random shuffle; only Reveal says which is the hidden drum.
- **No network.**
  - The GWW replay is bundled (imported JSON), not fetched, and the modulepreload polyfill (which can call fetch) is off.
  - npm run check:network serves the production build and opens every page with fetch, XMLHttpRequest, WebSocket, EventSource and sendBeacon stubbed. Workers are attached and their request logs watched. Negative controls (a main-thread fetch, a worker fetch) must be caught.
- **Held-out check.** Ten mystery drums with fresh seeds (games 1001 to 1010), never used for tuning, run once and recorded as they came out (tests/slow/heldout.test.ts, docs/RESULTS.md).
- **Archive.** A first M6, with Claude called at runtime through a proxy, is kept on branch archive/m6-agent for reference. It was never run against the API.

### M7 Polish and deploy
App:
- One entry page (index.html), three modes: Draw, Hear the shape (mystery and investigator), The isospectral drums (GWW). The test pages live under /dev/ and keep working for the checks.
- The first 5 seconds: dark canvas, one short instruction ("Draw a closed shape"), the drum rings on the first tap. Audio starts on that first user gesture (autoplay rules).
- Tilted 3D view of the vibrating membrane; Draw stays top-down while drawing and tilts once the drum rings. One coherent visual identity and type system. Respect prefers-reduced-motion.
- Investigator searches in parallel workers (up to hardwareConcurrency - 1), each search's morph streamed. Target: a full investigation in under 12 s on the owner's laptop.
- Touch and pen; layouts from 375 px wide.
- A clear message, not a blank page, without the GPU features the app needs.
- Cross-origin isolation (COOP/COEP) only if something needs it.

README from RESULTS.md (every number traceable), MIT license, third-party notices. Driscoll (1997) values are left out unless confirmed from the paper.

Deploy: static build on Vercel, an og:image rendered from a real eigenmode, bundle size and first-load time reported.

Done when all existing tests and browser checks pass against the production build, plus a smoke test of index.html covering all three modes, the 12 s investigation target and the no-network check.

Decisions taken in M7:
- **Structure.**
  - src/app holds the shell (main.ts), one module per mode, a shared drum registry (drums.ts) and lazy audio (sound.ts).
  - Hear and Isospectral are built on first visit, so the first screen starts only the drawing workers.
  - The test pages moved to dev/.
- **First gesture.**
  - The AudioContext is created by the first pointerdown on the canvas, so it starts running.
  - Drums loaded before that are handed to the synthesizer when it starts.
  - Drawing is the first gesture, so the drum is ready to ring on the first tap.
- **Camera.**
  - One perspective camera. Looking straight down it maps the plane z = 0 to the screen with a uniform scale, so strokes stay in exact screen space.
  - On the drum's first strike it eases (1.1 s) to a 49-degree tilt around the drum, and starting a new stroke flattens it again.
  - Taps are picked by a ray-plane intersection in any camera state.
  - Under prefers-reduced-motion the camera jumps, ripples are off and displacement is halved.
- **Membrane scale.**
  - The displacement u = Σ c_n φ_n is about level × A^(-1/2), a few hundredths, so a fixed height factor left the tilted membrane flat.
  - Height and colour are now scaled by the current ring's peak level. The membrane rises to about 0.22 of its radius at the strike and settles as the sound decays.
- **Visual identity.**
  - A dark membrane-blue ground, cyan for the drum, amber for truth (reveal, the hidden drum), green and coral only for fit and no fit, one hue per search.
  - Sans for words, monospace with tabular figures for numbers.
  - Type scale 12 / 14 / 16 / 22 / 32 px on an 8 px grid (src/app/app.css).
- **Parallel investigator.**
  - investigateSpectrum runs its three starts concurrently; the results do not depend on the order.
  - The page gives each start its own search worker and scores in a pool of drawing workers (src/app/pools.ts, min(3, hardwareConcurrency - 1) each, warmed up at creation).
  - Rendering is capped at about 60 fps: headless Chrome draws at about 145 fps, which competed with the workers (14.1 s before the cap, 11.1 to 12.5 s after).
  - The search itself is unchanged. Changes that would alter results (for example stopping the polish at its plateau) were not made after the held-out run.
- **Fallback.**
  - The app needs WebGL2 with RGBA32F textures (read with texelFetch, core WebGL2), its shaders compiling, and AudioWorklet; src/app/support.ts checks all four.
  - It never renders to a float target, so EXT_color_buffer_float is not required; only /dev/glcheck uses float render targets.
- **Cross-origin isolation is not needed:** no SharedArrayBuffer, no Atomics, no high-resolution timers.
- **Deployment.**
  - vercel.json builds with npm run build and serves dist/, with immutable caching for hashed assets.
  - Its Content-Security-Policy has connect-src 'none', so the browser itself refuses any network call.
  - The preview server sends the same headers, so every browser check runs under that policy. The network check's control page bypasses it, so its controls still test the check's own instrumentation.
- **Share image.**
  - public/og.png (npm run og) is drums A and B at the same eigenvalue (mode 8, λ = 46.3019 for both), rasterized from the P1 solution in Node and PNG-encoded with zlib.
  - SITE_URL makes the og:image URL absolute at build time.
- **Checks against the production build.** scripts/cdp.mjs builds once per run and serves dist/; KAC_DEV=1 uses the dev server instead.

### M7 UI and visual pass (four phases, before deploy)
Goal: visually striking, fluid to use, restraint over decoration. Two layers: a plain layer anyone understands in five
seconds, and "Show the math" (one switch) holding every technical detail; nothing technical was removed, only moved.

Decisions:
- **Renderer.** The raw WebGL2 renderer stays (no three.js): the membrane shader is validated against the CPU and tied
  to the audio clock.
  - The scene renders into an RGBA16F target with 4x MSAA, then a 5-level bloom (Jimenez: 13-tap downsample with a
    Karis average and a soft-knee threshold, 3x3 tent upsample), then ACES (fitted), grain, vignette and dither.
  - Without EXT_color_buffer_float, an 8-bit MSAA target with the tone map in the drum shader, no bloom.
  - The pipeline compiles in the background (KHR_parallel_shader_compile) once the first frame is on screen.
  - The dev pages and the GPU check keep drawing straight to the canvas with the same nodal-line code, so
    check:visual still tests what the app draws.
- **Membrane material.** Dark lacquer: saturated warm crests and cool troughs, Lambert plus specular from a soft
  environment, a Fresnel rim, faint iso-height lines. Smooth normals come from recovered vertex gradients of the modes
  (area-weighted P1 gradients, exact for linear fields, first order otherwise), used for shading only; displacement
  and nodal lines stay exactly P1. The old shader halo around nodal lines was cut at triangle edges (blocky); nodal
  lines are now emissive and bloom instead.
- **Frame pacing and quality.** A 60 Hz pacer (each frame due 1/60 s after the last was due, give or take half a
  display period) averages 60 fps at 60 to 145 Hz; the old "15 ms since the last frame" cap gave 48 fps at 145 Hz.
  Quality tiers (DPR 2, 1.5, 1; bloom 5, 3, off) step down after 1.5 s of frames 35% slower than the schedule, back up
  after 8 s of headroom, never into a tier that failed in the last minute.
- **Camera.** Critically damped springs; pointer parallax up to 3 degrees, scaled by the tilt so a top-down camera
  keeps its exact screen mapping; it snaps exactly to its target when settled.
- **Motion.** Tokens in src/app/motion.ts (120/240/480 ms; snappy and gentle springs). DOM animation through
  motion/mini (transform and opacity only); WebGL choreography on the render clock. Mode switches use View
  Transitions. Reduced motion: no idle motion, parallax, afterimages or shake; a strike still moves the membrane.
- **Signature moments.** The intro drum's rim draws itself from the first frame (ink until its mesh is ready, then
  the drum's own rim at the same point); the membrane fades up and breathes in mode 1. A stroke snaps to its smoothed
  outline and the membrane floods in from its start point. Rejections shake and dissolve with plain words. A strike
  shows a 320 ms warm-white ring, deliberately not cyan so it is never read as a nodal line.
- **Presses.** Any press becomes a stroke only after moving 10 px: on a drum the press strikes it at once (and can still
  turn into a drawing), off a drum a stray tap does nothing (it used to flatten the view and show a rejection).
- **Audio start.** The AudioContext (suspended) and its worklet are built in idle time after the intro: constructing
  an AudioContext blocked the main thread for about 300 ms, which landed on the first tap. The first gesture resumes it.
- **Spectrum strip.** Log frequency from 40 Hz to 2 kHz with the As labelled; one emissive line per mode at
  f_n = c √λ_n; brightness from VisualVoices.drumEnvelopes (the synth's envelope formulas). Mirror variant for two
  spectra.
- **Structure.** Top bar (brand, modes, the math switch), bottom action bar, one button style; Geist Sans and Geist
  Mono subsetted and served from the site (Mono loads only with the math layer). Hear the shape is a three-step flow
  with a sound tile, match meters (log scale, threshold tick) and a mirror strip. The candidate checks moved to the
  isospectral drums (segmented control), which also gained "Strike both". Shapes are fitted to their cells with
  padding and a reserved label band (fitView).
- **Phones.** One column: the stage with the strip, a bottom sheet whose collapsed line shows the step or verdict,
  the actions at the bottom.
- **Checks added.** npm run perf:app (fps with the full pipeline, frame work, tap-to-sound, long tasks during
  drawing, tapping and mode switches, forced slow frames); npm run check:layout (no text overlaps text or a shape,
  nothing clipped, WCAG AA contrast; 33 states at 1440x900 and 390x844, with negative controls); LDR and
  reduced-motion pixel checks in smoke:app; npm run size; npm run clips.

### M7 Beginner-friendliness pass
Problem: the site only made sense to people who already knew Kac's question. Goal: someone with no background
understands it in about a minute. KAC's own contribution is the inverse problem, so the story leads to it.

Decisions:
- **Hero** on a first visit (localStorage, in try/catch): "Every shape makes its own sound.", "Start the story (1 min)"
  and "Just play". Tapping or drawing on the drum counts as "Just play". Returning visitors land in free play; the
  About panel has "Replay the story". A shared link skips the hero.
- **Story** (src/app/story.ts): three chapters and an end card, nine steps, each one something the visitor does.
  It drives the real modes through small APIs (DrawApi, HearApi, IsoApi in context.ts); nothing is scripted or faked.
  Skip, Back, Next, progress dots, arrow keys and Escape. Reduced motion makes it static but complete.
  - Chapter 2 hides the visitor's own drawing when it is star-shaped (src/geom/kernel.ts: the kernel, the intersection
    of the edges' inner half-planes, is not empty), since the smooth radial search r(θ) can only describe
    star-shaped outlines. Otherwise it says so in one sentence and hides a ready-made drum.
  - The reveal's words follow the actual outcome: "Usually, yes." (a fit within 5% of the shape), "Same sound,
    different shape." (a fit, shaped differently), "Close." (no fit, but within 5%), "Not this time.". "Usually" is
    backed by a measurement on drawn-like blobs (tests/slow/drawn.test.ts, RESULTS.md).
- **Names.** Modes "Play a drum", "Hear it back", "Two drums, one sound", in the story's order. Plain words in the
  default layer: notes, still lines, same sound, mystery drum, how close the sound is.
- **The band** (top of the stage) holds the hero, the story card and a one-line cue; ctx.stageRect starts below it, so
  shapes never sit under text. First-time captions (ctx.explain) appear once ever, one at a time, never in the story.
- **Sound.** "Sound on?" on the first gesture; a visible hint, mentioning the iPhone silent switch, when the
  AudioContext is not running after it.
- **Share links.** The outline in the URL fragment (src/app/share.ts: centred, quantized to 1/512 world unit, zigzag
  varint deltas, base64url, version 1). A received outline goes through finishOutline, the same limits and mesh-scale
  treatment as a stroke (split out of strokeToShape). Opening a link offers "Hear it back" (a guess-my-drum challenge)
  or "Show me the drum". No network: CSP unchanged.
- **Framing.** fitView now holds for every tilt and yaw within the pointer parallax (and the pair's slow drift), so a
  resting pointer near the bottom can no longer push a drum into the label band.
- **Fixes.** The specular highlight is broader and rolled off (x / (1 + x)) below the bloom range, so steep crests no
  longer show white blobs. The Hear panel reads "What the searches found" once the verdict is in.

## Cut order if time runs short
Mic input, then extra presets. Never cut the isospectral demo.

## Demo video (about 75 s)
1. 0 to 5 s: draw a blob, tap it, and it rings and glows.
2. Strike at different points and the timbre changes.
3. The GWW pair: two different shapes that sound identical.
4. Mystery drum: the shape is reconstructed from its sound alone.
5. The investigator: two candidate outlines both fit the spectrum, and why both are right.

## Known limits (state them honestly in the README)
- Linear FEM has an O(h²) eigenvalue error, and the error grows for higher modes.
- An ideal membrane, not a real drumhead (no air loading, no stiffness).
- Driscoll (1997) reference values must be verified against the paper before appearing in the README.
