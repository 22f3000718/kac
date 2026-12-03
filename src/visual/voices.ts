import { DEFAULT_PARAMS, drumGain, fadeLength, stealFade, strikeAmplitudes, tuneModes, type DrumData, type ModeTuning, type SynthParams } from '../audio/dsp/modal';
import type { StartedStrike } from '../audio/messages';

// Visual time dilation: mode n is drawn at f_n * F_VIS / f_1, so the fundamental moves at F_VIS Hz and every
// frequency ratio is kept, while the envelopes a_n exp(-sigma_n t) run in real time like the audio.
export const F_VIS = 1.75;
const PRUNE_LEVEL = 1e-7;

interface VDrum {
  data: DrumData;
  gain: number;
  tuning: ModeTuning;
  rate: number; // F_VIS / f_1
}

interface VVoice {
  id: number;
  drumId: string;
  drum: VDrum;
  amp: Float64Array; // signed a_n at time tRef
  tRef: number;
  start: number; // audio time of the first sample, NaN until the engine reports it
  fadeStart: number; // audio time the steal fade began, NaN if none
}

// Main-thread mirror of the synthesizer's voices, built from the same strike events with the same formulas
// (tuneModes, strikeAmplitudes, stealFade). Times are on the AudioContext clock, in seconds.
export class VisualVoices {
  params: SynthParams;
  private readonly drums = new Map<string, VDrum>();
  private readonly voices = new Map<number, VVoice>();

  constructor(
    readonly sampleRate: number,
    params: Partial<SynthParams> = {},
  ) {
    this.params = { ...DEFAULT_PARAMS, ...params };
  }

  loadDrum(id: string, data: DrumData): void {
    const tuning = tuneModes(data.lambdas, this.params, this.sampleRate);
    this.drums.set(id, { data, gain: drumGain(data), tuning, rate: F_VIS / tuning.freqs[0] });
  }

  // Voices already prepared keep their own reference to the drum's data.
  unloadDrum(id: string): void {
    this.drums.delete(id);
  }

  // Damping changes act on ringing voices from `at` on: carry each envelope to `at` under the old rates first.
  setParams(p: Partial<SynthParams>, at: number): void {
    for (const v of this.voices.values()) {
      if (!(v.start <= at)) continue;
      const s = v.drum.tuning.sigma;
      for (let n = 0; n < v.amp.length; n++) v.amp[n] *= Math.exp(-s[n] * (at - v.tRef));
      v.tRef = at;
    }
    this.params = { ...this.params, ...p };
    for (const d of this.drums.values()) d.tuning = tuneModes(d.data.lambdas, this.params, this.sampleRate);
  }

  // When the strike is sent: amplitudes from the parameters in effect, exactly as the synth computes them.
  prepare(id: number, drumId: string, vertices: ArrayLike<number>, weights: ArrayLike<number>, velocity: number): void {
    const drum = this.drums.get(drumId);
    if (!drum) throw new Error(`unknown drum ${drumId}`);
    const amp = strikeAmplitudes(drum.data, drum.gain, drum.tuning.contact, vertices, weights, velocity);
    this.voices.set(id, { id, drumId, drum, amp, tRef: NaN, start: NaN, fadeStart: NaN });
  }

  // When the engine reports the start frame and the voices this strike ended.
  started(s: StartedStrike): void {
    const t = s.frame / this.sampleRate;
    const v = this.voices.get(s.id);
    if (v) {
      v.start = t;
      v.tRef = t;
    }
    if (s.stolenId !== null) {
      const old = this.voices.get(s.stolenId);
      if (old) {
        if (fadeLength(this.params.fadeMs, this.sampleRate) > 0) old.fadeStart = t;
        else this.voices.delete(s.stolenId);
      }
    }
    for (const d of s.dropped) this.voices.delete(d);
  }

  private fade(v: VVoice, t: number): number {
    if (Number.isNaN(v.fadeStart)) return 1;
    return stealFade(Math.max(0, (t - v.fadeStart) * this.sampleRate), fadeLength(this.params.fadeMs, this.sampleRate));
  }

  // |a_n| exp(-sigma_n (t - t0)) times the steal fade; false if the voice has not started or is gone.
  envelope(id: number, t: number, out: Float64Array): boolean {
    const v = this.voices.get(id);
    if (!v || !(v.start <= t)) return false;
    const g = this.fade(v, t);
    const s = v.drum.tuning.sigma;
    for (let n = 0; n < v.amp.length; n++) out[n] = g * Math.abs(v.amp[n]) * Math.exp(-s[n] * (t - v.tRef));
    return true;
  }

  // Per-mode envelopes of a drum, summed over its voices (the spectrum strip's brightness). Same formulas as envelope.
  drumEnvelopes(drumId: string, t: number, out: Float32Array): void {
    out.fill(0);
    for (const v of this.voices.values()) {
      if (v.drumId !== drumId || !(v.start <= t)) continue;
      const g = this.fade(v, t);
      const s = v.drum.tuning.sigma;
      for (let n = 0; n < v.amp.length && n < out.length; n++) out[n] += g * Math.abs(v.amp[n]) * Math.exp(-s[n] * (t - v.tRef));
    }
  }

  tuning(id: number): ModeTuning | null {
    return this.voices.get(id)?.drum.tuning ?? null;
  }

  amplitude(id: number, n: number): number {
    return this.voices.get(id)?.amp[n] ?? 0;
  }

  get voiceCount(): number {
    return this.voices.size;
  }

  // Drops every voice, of any drum, whose envelope has fallen below the pruning level or whose steal fade is over
  // (coefficients only prunes the drum it draws).
  prune(t: number): void {
    for (const v of this.voices.values()) {
      if (!(v.start <= t)) continue;
      const g = this.fade(v, t);
      const s = v.drum.tuning.sigma;
      let e2 = 0;
      for (let n = 0; n < v.amp.length; n++) e2 += (g * v.amp[n] * Math.exp(-s[n] * (t - v.tRef))) ** 2;
      if (g === 0 || Math.sqrt(e2) < PRUNE_LEVEL) this.voices.delete(v.id);
    }
  }

  // Displacement coefficients c_n(t) = sum over this drum's voices of a_n exp(-sigma_n (t - t0)) fade sin(omega_n tau F_VIS / f_1),
  // so u(v, t) = sum_n c_n phi_n(v). Returns the summed RSS envelope (for gating the nodal lines). Prunes silent voices.
  coefficients(drumId: string, t: number, out: Float32Array): number {
    out.fill(0);
    let level = 0;
    for (const v of this.voices.values()) {
      if (v.drumId !== drumId || !(v.start <= t)) continue;
      const g = this.fade(v, t);
      const { freqs, sigma } = v.drum.tuning;
      const w = 2 * Math.PI * v.drum.rate;
      const tau = t - v.start;
      let e2 = 0;
      for (let n = 0; n < v.amp.length; n++) {
        const env = g * v.amp[n] * Math.exp(-sigma[n] * (t - v.tRef));
        out[n] += env * Math.sin(w * freqs[n] * tau);
        e2 += env * env;
      }
      if (g === 0 || Math.sqrt(e2) < PRUNE_LEVEL) this.voices.delete(v.id);
      else level += Math.sqrt(e2);
    }
    return level;
  }
}
