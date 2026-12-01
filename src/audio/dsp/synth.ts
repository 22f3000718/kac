import { DEFAULT_PARAMS, drumGain, fadeLength, stealFade, strikeAmplitudes, tuneModes, type DrumData, type ModeTuning, type SynthParams } from './modal';

interface DrumState {
  data: DrumData;
  gain: number;
  tuning: ModeTuning;
  cr: Float64Array; // per-sample multiplier c_n = exp((-sigma_n + i omega_n) / fs)
  ci: Float64Array;
}

interface Voice {
  id: number;
  drum: DrumState;
  re: Float64Array; // phasor z_n; the voice outputs sum_n Im(z_n)
  im: Float64Array;
  fadePos: number; // -1 while sounding, else samples into the steal fade
}

export interface StrikeResult {
  stole: boolean;
  stolenId: number | null; // voice put into its steal fade by this strike
  dropped: number[]; // fading voices cut by the burst guard
  amplitudes: Float64Array;
}

const RELEASE_LEVEL = 1e-6; // a voice whose sum_n |z_n| falls below -120 dBFS is released
const MODE_FLOOR = 1e-10;

// Modal synthesizer: each voice is a sum of exponentially decaying sinusoids
// a_n exp(-sigma_n t) sin(omega_n t), advanced by one complex multiplication per mode and sample.
export class ModalSynth {
  readonly sampleRate: number;
  params: SynthParams;
  readonly stats = { strikes: 0, steals: 0 };
  private drums = new Map<string, DrumState>();
  private drum: DrumState | null = null;
  private voices: Voice[] = [];
  private pool: Voice[] = [];
  private tmp = new Float64Array(128);
  private nextId = -1; // ids for strikes that bring none; callers use ids >= 0

  constructor(sampleRate: number, params: Partial<SynthParams> = {}) {
    this.sampleRate = sampleRate;
    this.params = { ...DEFAULT_PARAMS, ...params };
  }

  setParams(p: Partial<SynthParams>): void {
    this.params = { ...this.params, ...p };
    for (const d of this.drums.values()) this.tune(d);
  }

  // Each drum is prepared once; strikes then select it by id. Voices already ringing keep their own drum.
  loadDrum(id: string, data: DrumData): void {
    const n = data.nModes;
    const d: DrumState = { data, gain: drumGain(data), tuning: tuneModes(data.lambdas, this.params, this.sampleRate), cr: new Float64Array(n), ci: new Float64Array(n) };
    this.tune(d);
    this.drums.set(id, d);
    if (!this.drum) this.drum = d;
  }

  hasDrum(id: string): boolean {
    return this.drums.has(id);
  }

  // Voices keep their own reference to the drum's data, so they ring on after it is unloaded.
  unloadDrum(id: string): void {
    const d = this.drums.get(id);
    this.drums.delete(id);
    if (d && this.drum === d) this.drum = this.drums.values().next().value ?? null;
  }

  selectDrum(id: string): void {
    const d = this.drums.get(id);
    if (!d) throw new Error(`unknown drum ${id}`);
    this.drum = d;
  }

  setDrum(data: DrumData): void {
    this.loadDrum('default', data);
    this.selectDrum('default');
  }

  get activeVoices(): number {
    return this.voices.length;
  }

  get soundingVoices(): number {
    let c = 0;
    for (const v of this.voices) if (v.fadePos < 0) c++;
    return c;
  }

  private tune(d: DrumState): void {
    d.tuning = tuneModes(d.data.lambdas, this.params, this.sampleRate);
    const { freqs, sigma } = d.tuning;
    for (let n = 0; n < d.data.nModes; n++) {
      const w = (2 * Math.PI * freqs[n]) / this.sampleRate;
      const r = Math.exp(-sigma[n] / this.sampleRate);
      d.cr[n] = r * Math.cos(w);
      d.ci[n] = r * Math.sin(w);
    }
  }

  // Strike at the point with barycentric weights over three mesh vertices.
  strike(vertices: ArrayLike<number>, weights: ArrayLike<number>, velocity: number, drumId?: string, voiceId = this.nextId--): StrikeResult {
    if (drumId !== undefined) this.selectDrum(drumId);
    const d = this.drum;
    if (!d) throw new Error('no drum loaded');
    const N = d.data.nModes;
    const amps = strikeAmplitudes(d.data, d.gain, d.tuning.contact, vertices, weights, velocity);

    let stolenId: number | null = null;
    if (this.soundingVoices >= this.params.maxVoices) {
      const oldest = this.voices.find((v) => v.fadePos < 0);
      if (oldest) {
        stolenId = oldest.id;
        this.stats.steals++;
        if (this.fadeLen() > 0) oldest.fadePos = 0;
        else this.release(this.voices.indexOf(oldest));
      }
    }
    // Pathological burst (more strikes than voices within one fade): drop the oldest fading voice.
    const dropped: number[] = [];
    while (this.voices.length >= 2 * this.params.maxVoices + 4) {
      dropped.push(this.voices[0].id);
      this.release(0);
    }

    const v = this.alloc(N);
    v.id = voiceId;
    v.drum = d;
    v.re.set(amps);
    v.im.fill(0, 0, N);
    v.fadePos = -1;
    this.voices.push(v);
    this.stats.strikes++;
    return { stole: stolenId !== null, stolenId, dropped, amplitudes: amps };
  }

  // |z_n| times the steal-fade gain of the voice with this id, at the next sample to be rendered; false if gone.
  voiceEnvelope(id: number, out: Float64Array): boolean {
    const v = this.voices.find((x) => x.id === id);
    if (!v) return false;
    const g = v.fadePos < 0 ? 1 : stealFade(v.fadePos, this.fadeLen());
    for (let n = 0; n < v.drum.data.nModes; n++) out[n] = g * Math.hypot(v.re[n], v.im[n]);
    return true;
  }

  // Overwrites out with the mix of all voices.
  render(out: Float32Array | Float64Array): void {
    out.fill(0);
    if (this.tmp.length < out.length) this.tmp = new Float64Array(out.length);
    const len = out.length;
    const tmp = this.tmp;
    const fadeLen = this.fadeLen();
    for (let vi = 0; vi < this.voices.length; ) {
      const v = this.voices[vi];
      const { cr, ci } = v.drum;
      const N = v.drum.data.nModes;
      tmp.fill(0, 0, len);
      let total = 0;
      for (let n = 0; n < N; n++) {
        let re = v.re[n];
        let im = v.im[n];
        if (re === 0 && im === 0) continue;
        const a = cr[n];
        const b = ci[n];
        for (let k = 0; k < len; k++) {
          tmp[k] += im;
          const nr = re * a - im * b;
          im = re * b + im * a;
          re = nr;
        }
        const mag = Math.abs(re) + Math.abs(im);
        if (mag < MODE_FLOOR) re = im = 0;
        v.re[n] = re;
        v.im[n] = im;
        total += mag;
      }
      let done = total < RELEASE_LEVEL;
      if (v.fadePos < 0) {
        for (let k = 0; k < len; k++) out[k] += tmp[k];
      } else {
        for (let k = 0; k < len && v.fadePos < fadeLen; k++, v.fadePos++) out[k] += tmp[k] * stealFade(v.fadePos, fadeLen);
        if (v.fadePos >= fadeLen) done = true;
      }
      if (done) this.release(vi);
      else vi++;
    }
  }

  private fadeLen(): number {
    return fadeLength(this.params.fadeMs, this.sampleRate);
  }

  private alloc(n: number): Voice {
    for (let i = this.pool.length - 1; i >= 0; i--) {
      if (this.pool[i].re.length >= n) return this.pool.splice(i, 1)[0];
    }
    return { id: 0, drum: this.drum!, re: new Float64Array(n), im: new Float64Array(n), fadePos: -1 };
  }

  private release(i: number): void {
    this.pool.push(this.voices[i]);
    this.voices.splice(i, 1);
  }
}
