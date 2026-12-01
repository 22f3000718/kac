import { MasterBus } from './dsp/limiter';
import { ModalSynth } from './dsp/synth';
import type { FromWorklet, StrikeMessage, ToWorklet } from './messages';

// AudioWorkletGlobalScope, which the DOM lib does not describe.
declare const sampleRate: number;
declare const currentFrame: number;
declare function registerProcessor(name: string, ctor: new () => object): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class DrumProcessor extends AudioWorkletProcessor {
  private readonly synth = new ModalSynth(sampleRate);
  private readonly bus = new MasterBus(sampleRate, { gain: this.synth.params.masterGain });
  private readonly queue: StrikeMessage[] = [];

  constructor() {
    super();
    this.port.onmessage = (ev: MessageEvent<ToWorklet>) => {
      const m = ev.data;
      if (m.type === 'drum') this.synth.loadDrum(m.id, { lambdas: m.lambdas, rows: m.rows, nModes: m.nModes, nVertices: m.nVertices }, m.f0);
      else if (m.type === 'params') {
        this.synth.setParams(m.params);
        this.bus.gain = this.synth.params.masterGain;
      } else if (m.type === 'tune') {
        this.synth.selectDrum(m.id);
        this.synth.setParams({ f0: m.f0 });
      } else this.queue.push(m);
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const ch0 = out?.[0];
    if (!ch0) return true;
    // Strikes that arrived since the last quantum start together at its first frame.
    let started: FromWorklet | null = null;
    if (this.queue.length) {
      started = { type: 'started', strikes: [], voices: 0 };
      for (const s of this.queue) {
        const { stole } = this.synth.strike(s.vertices, s.weights, s.velocity, s.drum);
        started.strikes.push({ id: s.id, frame: currentFrame, stole });
      }
      this.queue.length = 0;
    }
    this.synth.render(ch0);
    this.bus.process(ch0);
    for (let c = 1; c < out.length; c++) out[c].set(ch0);
    if (started) {
      started.voices = this.synth.activeVoices;
      this.port.postMessage(started);
    }
    return true;
  }
}

registerProcessor('kac-drum', DrumProcessor);
