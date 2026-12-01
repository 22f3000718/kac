import type { StartedMessage, ToWorklet } from '../messages';
import { MasterBus } from './limiter';
import { ModalSynth } from './synth';

// Everything the AudioWorklet does, without the worklet scope, so Node tests drive the same code.
// Messages are applied in arrival order at the start of the next render quantum; strikes start on its first frame.
export class DrumEngine {
  readonly synth: ModalSynth;
  readonly bus: MasterBus;
  private readonly queue: ToWorklet[] = [];

  constructor(sampleRate: number) {
    this.synth = new ModalSynth(sampleRate);
    this.bus = new MasterBus(sampleRate, { gain: this.synth.params.masterGain });
  }

  post(m: ToWorklet): void {
    this.queue.push(m);
  }

  // Renders one quantum starting at audio frame `frame` into out; returns the strikes it started, if any.
  process(out: Float32Array | Float64Array, frame: number): StartedMessage | null {
    let started: StartedMessage | null = null;
    for (const m of this.queue) {
      if (m.type === 'drum') this.synth.loadDrum(m.id, { lambdas: m.lambdas, rows: m.rows, nModes: m.nModes, nVertices: m.nVertices });
      else if (m.type === 'unload') this.synth.unloadDrum(m.id);
      else if (m.type === 'params') {
        this.synth.setParams(m.params);
        this.bus.gain = this.synth.params.masterGain;
      } else if (this.synth.hasDrum(m.drum)) {
        const r = this.synth.strike(m.vertices, m.weights, m.velocity, m.drum, m.id);
        started ??= { type: 'started', strikes: [], voices: 0 };
        started.strikes.push({ id: m.id, frame, stole: r.stole, stolenId: r.stolenId, dropped: r.dropped });
      }
    }
    this.queue.length = 0;
    this.synth.render(out);
    this.bus.process(out);
    if (started) started.voices = this.synth.activeVoices;
    return started;
  }
}
