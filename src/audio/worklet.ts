import { DrumEngine } from './dsp/engine';
import type { ToWorklet } from './messages';

// AudioWorkletGlobalScope, which the DOM lib does not describe.
declare const sampleRate: number;
declare const currentFrame: number;
declare function registerProcessor(name: string, ctor: new () => object): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class DrumProcessor extends AudioWorkletProcessor {
  private readonly engine = new DrumEngine(sampleRate);

  constructor() {
    super();
    this.port.onmessage = (ev: MessageEvent<ToWorklet>) => this.engine.post(ev.data);
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const ch0 = out?.[0];
    if (!ch0) return true;
    const started = this.engine.process(ch0, currentFrame);
    for (let c = 1; c < out.length; c++) out[c].set(ch0);
    if (started) this.port.postMessage(started);
    return true;
  }
}

registerProcessor('kac-drum', DrumProcessor);
