# How KAC was built

KAC was built over two days, 2026-12-01 and 2026-12-02, by Akshay working with Claude in two roles. The app itself
uses no AI: it is a static site with no API keys and no network calls at runtime (checked by tests/noNetwork.test.ts
and npm run check:network).

## Who did what

- **Claude in a chat conversation: planner and reviewer.**
  - Worked out the plan with Akshay.
  - Wrote each milestone's specification and done-when tests.
  - Reviewed every milestone report and wrote the corrections.
- **Claude Code (Claude Opus 5.5): builder.** Wrote the code, the tests and the documents in the repository, ran
  every check and reported the measured numbers.
- **Akshay: decides.** Read the plans, reports and reviews, made the decisions, and relayed each specification and
  review from the chat to Claude Code. The two Claude roles never talked to each other directly.

## Decisions by Akshay

- Choosing KAC ("Can you hear the shape of a drum?") as the project.
- Ruling out manufacturing themes for it.
- Building the project with Claude rather than featuring Claude inside it.
- No AI at runtime: a static site with no keys and no network calls. A first version of M6 called Claude at runtime;
  it was archived unused (branch archive/m6-agent, 128abff) and rebuilt as deterministic code.

## Workflow

- **Planning in chat.** The project, the choice of P1 finite elements over finite differences, the physics reference and
  the seven milestones with their done-when tests were worked out in the chat before any code. The result is
  docs/PLAN.md.
- **CLAUDE.md as the standing brief.** It holds what the project is, the environment rules, the stack, the code style
  and the workflow rules. Claude Code reads it at the start of every session, and it also carries the Status section.
  - The environment rules include: everything on D:, no global installs, ask before large downloads, tests only via
    npm test.
  - The workflow rules include: one milestone at a time; tests against analytic results first; never weaken a tolerance
    without saying why; commit per milestone.
- **One milestone per prompt.** Each prompt to Claude Code gave one milestone's specification and its done-when tests.
  A prompt sometimes began with corrections from the review of the previous milestone, committed separately first.
  Claude Code did not start the next milestone until the review had come back.
- **Tests first.**
  - For numerical code, the tests come first, written against analytic results: rectangle and disk spectra,
    convergence orders, the exact isospectrality of the GWW pair under transplantation, finite-difference gradient
    checks, and Bernstein's bound for clicks.
  - Then the implementation; then the measured numbers are reported, whether or not they pass.
  - Browser behavior is checked by scripts that drive headless Chrome over the DevTools protocol (scripts/*.mjs).
- **A review after each milestone.**
  - Claude Code ended each milestone with a report: the numbers against each done-when item, the decisions taken and
    anything unresolved.
  - Akshay took the report to the reviewing chat, decided on its review, and relayed acceptance and corrections.
  - Every published number lives in docs/RESULTS.md with the test or script that produces it.

## Problems Claude Code caught itself

Found by its own tests, checks or measurements during a milestone, and fixed before the milestone was reported.

- **M1, b506af9**
  - Vitest failed every suite when the working directory had a lowercase drive letter (d:\ vs D:\). Fixed with a
    launcher, scripts/vitest.mjs.
  - The exact-eigenvalue test for GWW drum A came out at 0.53% at mesh level 48. The mesh was refined to level 64
    (0.375%); the tolerance was not changed.
  - An interleaved block kernel for Lanczos was measured slower (386 ms against 275 ms) and reverted.
  - Parallel test files skewed the timing gate; the files now run sequentially.
- **M2, 8de7a0e**
  - The contact-filter series had a wrong coefficient (0.25 instead of 0.75), and the test's expected half-power
    frequency was wrong too; both were fixed.
  - The ceiling test was trivially passing: random taps never reached the limiter. A worst-case hammer sequence was
    added (+1.05 dBFS into the limiter, -0.93 dBFS out).
  - The steal-window click check started one sample late and missed the jump of a hard cut.
  - The headless smoke lost clicks (canvas outside the default viewport) and measured about 560 ms latency (a heavy
    per-frame redraw blocked the main thread). Both were fixed, latency to a median of about 17 ms.
- **Pitch change, 3377724.** Raising the test drum's pitch exposed analysis artifacts in three M2 tests: the spurious-peak
  check, the decay estimate (biased by up to 3.1%) and the hammer level. Each was verified against the exact modal sum
  and the measurement fixed, without loosening a tolerance.
- **M3, 94b357e**
  - The nodal-line shader produced spurs and infinite distances near zero vertices. It was replaced by the exact P1 zero
    set per triangle.
  - Coverage gaps of about 1.1 px were traced to isolated zero vertices.
  - An M1 timing drift (482 to 576 ms) was traced to machine load, documented and not "fixed".
- **M3 corrections, 23af6e1**
  - After the rim change, the nodal check showed a 1.7 px notch at the rim; it now checks nodal lines plus rim against
    the zero set plus the boundary edges.
  - One test expectation about boundary zeros was itself wrong and was restated.
- **M4, c04adcb**
  - The 1000-stroke fuzz found a stroke whose 61 to 72 degree corners made Ruppert refinement never terminate. The
    sharp-corner cut was raised to 80 degrees.
  - Figure-eights were rejected with the wrong reason; rounded star tips escaped the corner cut; the overshoot cut was
    too permissive; two thin-neck expectations were wrong.
  - The first stroke was slow until the workers were warmed up at spawn.
  - Visual voices of unloaded drums were never pruned.
- **M5, 16f7d1b**
  - The first smooth mesh map (harmonic extension) stopped being monotone for larger harmonics and inverted triangles.
    It was replaced by a radial map.
  - Gauss-Newton steps 25 to 700 times the trust radius slowed convergence; steps are now limited by raising the
    damping.
  - With 15 modes the GWW fit was poorly determined (smallest singular value 7.6e-3 against 3.9); the GWW search uses
    20.
  - Without a mesh-error correction the coarse phase bent the GWW corners by 0.13 to 0.2.
  - 45 of 50 ellipses passed before continuation in modes and harmonics; 49 of 50 after.
  - The blind GWW search, on independent meshes with no knowledge of drum A, was first given a fixed bound: within 1%
    of A at about 2,600 vertices. It came out at 1.88%, so the bound failed. The test was changed to a convergence
    criterion, and the change and the failing number were reported in the milestone report.
    - The first number shows that a fixed bound measures the mesh, not the method. On these meshes the exact drum A
      itself mismatches B's target spectrum by 4.3e-3 rms, while the search found a polygon at 1.1e-3. The eigenvalues
      cannot separate shapes closer than the P1 error, so the shape the search settles on moves with the mesh.
    - The convergence test asks what the method must deliver: the distance to A shrinks as the mesh is refined. It went
      from 1.88% at 2,600 vertices to 0.41% at 10,000, while staying 32% from B. A fixed 1% bound would have passed or
      failed depending on the mesh chosen, not on whether the search finds A.
- **M5 checks, ee116f7.** A refactor in this commit silently changed every mystery drum's search start; the smoke test
  caught it with one solve at 10.45 s (limit 10 s). The M5 starts were restored before the ten counted smoke runs.
- **M6 (deterministic investigator)**
  - The heat-trace estimate was biased by the P1 discretization: on the square, exact eigenvalues gave -0.8% area and
    P1 eigenvalues -3.1%. The excess was measured (c = 0.0757 to 0.0775 for all 40 modes) and removed.
  - Windows starting below t = 3/lambda_40 gave errors over 10% and were dropped.
  - A first fit threshold of 3e-3 would have accepted a near miss 3.2% off the right shape; it was set to 1e-3 from
    measurements.
  - With 15-mode searches, three of the ten mystery drums rested on a single fitting search; the searches now fit 20
    modes (26 of 30 fit).
  - The network check's negative control showed that a fetch inside a worker was invisible to the page's request log.
    Workers are now attached and watched.
  - The candidate tests' seeds happened to give the same candidate order twice; they now pick seeds that give both.

- **M7, commit "M7 Polish and deploy (in progress)"**
  - The app's first smoke found a crash in the isospectral replay: a frame timestamp can be slightly older than the
    replay's start, which made the frame index negative. The same pattern was guarded in the dev page.
  - The tilted membrane looked flat. The displacement is a few hundredths of a world unit, because the strike amplitudes
    are the audio's, so height and colour are now scaled by each ring's peak level.
  - The app started 13 workers at load. Two modes are now built on first visit, and the first screen starts two.
  - The parallel investigation took 14.1 s in the first app smoke. Headless Chrome renders at about 145 fps, and that
    competed with the search workers. Rendering is now capped at about 60 fps: 11.1 to 12.5 s afterwards.
  - The first-load measurement first counted the page's earlier unthrottled load and duplicate requests, and Chrome's
    byte counts for worker scripts were header-sized. It now counts one measured navigation, and sizes each distinct
    file at the gzip size the server sends.
  - Under the deployment's Content-Security-Policy the network check's worker control was blocked before it reached the
    request log. The control page now bypasses the policy; every other page runs under it.
  - Two README claims did not match RESULTS.md and were corrected before the commit: the P1 error at mode 20 (about
    0.75%, not 0.3%), and the random-target near misses described as within the investigator's threshold.

## Corrections that came from review

Written by the reviewing chat from Claude Code's milestone reports, decided on and relayed by Akshay, and committed as
their own change before the next milestone.

- **After M1, 7c26035.**
  - The npm cache path in CLAUDE.md was wrong.
  - Added the rule to run tests only through npm test.
  - Added M4 follow-ups: rerun the GWW independent-mesh and disk-split tests on the real mesher.
  - Added a note that the Driscoll (1997) reference values must be checked against the paper before being quoted.
  - Added a 3k-vertex cap for live drums, since the 3k gate had no headroom.
- **After M2, 3377724.** Pitch: size must count. One global constant f = c sqrt(lambda) replaced the per-drum
  normalization, with a test that scaling a shape by k divides every frequency by k.
- **After M3, 23af6e1.**
  - The pitch range must come from limiting the drawn size, never from rescaling frequencies (pitchScale exactly 1 for
    every accepted shape).
  - The rim must be its own line pass from the boundary edges.
  - The limiter needed a realistic-play test, with the click bound checked at the output rather than before the limiter.
- **After M4, 6de53b3.**
  - The corner explanation in PLAN.md was wrong. With a 25-degree minimum angle an all-boundary triangle is forced only
    below 50 degrees, and cutting a tip changes the continuous domain.
  - docs/RESULTS.md was created and backfilled.
- **After M5, ee116f7.** A leak audit of the coarse-phase correction. It found two real leaks:
  - the GWW runs were given a coarse target computed from drum B's own mesh;
  - the mystery page sized its answer panel from the hidden outline.

  Both were removed, and a test now reruns a mystery solve from the spectrum alone with a bit-identical result. Two
  more checks:
  - a ten-run flake measurement of the mystery smoke;
  - the GWW result restated as "aimed at B's spectrum, settled at A".
- **After the first M6, archived at 128abff (branch archive/m6-agent).** A scope change. The first M6 called Claude at
  runtime through a proxy; it was archived unused, never run against the API. M6 was rebuilt as deterministic code,
  with a test that no page makes a network request.
- **After M6, commit "M6 fixes: no candidate tell, held-out check, authorship".**
  - A candidate tell: the hidden drum's target spectrum and the candidates' scores used the same mesh, so the candidate
    that was the hidden drum scored exactly 0. The target now comes from a separate reference mesh.
  - A held-out check: ten fresh mystery drums, run once and recorded as they came out.
  - This document: it now describes the two Claude roles, with Akshay deciding.
