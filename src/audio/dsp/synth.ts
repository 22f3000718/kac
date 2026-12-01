import { contactWeight, DEFAULT_PARAMS, drumGain, modeDamping, modeFrequencies, type DrumData, type SynthParams } from './modal';

interface DrumState {
  data: DrumData;
  f0: number;
  gain: number;
  weights: Float64Array; // contact filter per mode
  cr: Float64Array; // per-sample multiplier c_n = exp((-sigma_n + i omega_n) / fs)
  ci: Float64Array;
}

interface Voice {
  drum: DrumState;
  re: Float64Array; // phasor z_n; the voice outputs sum_n Im(z_n)
  im: Float64Array;
  fadePos: number; // -1 while sounding, else samples into the steal fade
}

export interface StrikeResult {
  stole: boolean;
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

  constructor(sampleRate: number, params: Partial<SynthParams> = {}) {
    this.sampleRate = sampleRate;
    this.params = { ...DEFAULT_PARAMS, ...params };
  }

  // p.f0, if given, retunes the selected drum; every other parameter applies to all drums.
  setParams(p: Partial<SynthParams>): void {
    this.params = { ...this.params, ...p };
    if (p.f0 !== undefined && this.drum) this.drum.f0 = p.f0;
    for (const d of this.drums.values()) this.tune(d);
  }

  // Each drum is prepared once; strikes then select it by id. Voices already ringing keep their own drum.
  loadDrum(id: string, data: DrumData, f0 = this.params.f0): void {
    const n = data.nModes;
    const d: DrumState = { data, f0, gain: drumGain(data), weights: new Float64Array(n), cr: new Float64Array(n), ci: new Float64Array(n) };
    this.tune(d);
    this.drums.set(id, d);
    if (!this.drum) this.drum = d;
  }

  selectDrum(id: string): void {
    const d = this.drums.get(id);
    if (!d) throw new Error(`unknown drum ${id}`);
    this.drum = d;
  }

  setDrum(data: DrumData, f0?: number): void {
    this.loadDrum('default', data, f0);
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
    const { dampA, dampB, contactMs } = this.params;
    const freqs = modeFrequencies(d.data.lambdas, d.f0);
    const sigma = modeDamping(freqs, dampA, dampB);
    const nyq = Math.min(20000, 0.45 * this.sampleRate);
    for (let n = 0; n < d.data.nModes; n++) {
      const w = (2 * Math.PI * freqs[n]) / this.sampleRate;
      const r = Math.exp(-sigma[n] / this.sampleRate);
      d.cr[n] = r * Math.cos(w);
      d.ci[n] = r * Math.sin(w);
      d.weights[n] = freqs[n] < nyq ? contactWeight(2 * Math.PI * freqs[n], contactMs / 1000) : 0;
    }
  }

  // Strike at the point with barycentric weights over three mesh vertices.
  // a_n = velocity * gain * W(omega_n) * phi_n(point), phi_n interpolated linearly as in the P1 basis.
  strike(vertices: ArrayLike<number>, weights: ArrayLike<number>, velocity: number, drumId?: string): StrikeResult {
    if (drumId !== undefined) this.selectDrum(drumId);
    const d = this.drum;
    if (!d) throw new Error('no drum loaded');
    const N = d.data.nModes;
    const rows = d.data.rows;
    const amps = new Float64Array(N);
    for (let j = 0; j < 3; j++) {
      const w = weights[j];
      if (w === 0) continue;
      const base = vertices[j] * N;
      for (let n = 0; n < N; n++) amps[n] += w * rows[base + n];
    }
    for (let n = 0; n < N; n++) amps[n] *= velocity * d.gain * d.weights[n];

    let stole = false;
    if (this.soundingVoices >= this.params.maxVoices) {
      const oldest = this.voices.find((v) => v.fadePos < 0);
      if (oldest) {
        stole = true;
        this.stats.steals++;
        if (this.fadeLength() > 0) oldest.fadePos = 0;
        else this.release(this.voices.indexOf(oldest));
      }
    }
    // Pathological burst (more strikes than voices within one fade): drop the oldest fading voice.
    while (this.voices.length >= 2 * this.params.maxVoices + 4) this.release(0);

    const v = this.alloc(N);
    v.drum = d;
    v.re.set(amps);
    v.im.fill(0, 0, N);
    v.fadePos = -1;
    this.voices.push(v);
    this.stats.strikes++;
    return { stole, amplitudes: amps };
  }

  // Overwrites out with the mix of all voices.
  render(out: Float32Array | Float64Array): void {
    out.fill(0);
    if (this.tmp.length < out.length) this.tmp = new Float64Array(out.length);
    const len = out.length;
    const tmp = this.tmp;
    const fadeLen = this.fadeLength();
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
        // Raised-cosine fade to zero over fadeLen samples.
        for (let k = 0; k < len && v.fadePos < fadeLen; k++, v.fadePos++) out[k] += tmp[k] * 0.5 * (1 + Math.cos((Math.PI * v.fadePos) / fadeLen));
        if (v.fadePos >= fadeLen) done = true;
      }
      if (done) this.release(vi);
      else vi++;
    }
  }

  private fadeLength(): number {
    return Math.round((this.params.fadeMs / 1000) * this.sampleRate);
  }

  private alloc(n: number): Voice {
    for (let i = this.pool.length - 1; i >= 0; i--) {
      if (this.pool[i].re.length >= n) return this.pool.splice(i, 1)[0];
    }
    return { drum: this.drum!, re: new Float64Array(n), im: new Float64Array(n), fadePos: -1 };
  }

  private release(i: number): void {
    this.pool.push(this.voices[i]);
    this.voices.splice(i, 1);
  }
}
