import type { Location } from '../geom/locate';
import type { DrumData, SynthParams } from './dsp/modal';
import type { FromWorklet, StartedStrike, ToWorklet } from './messages';
import workletUrl from './worklet.ts?worker&url';

export interface StrikeTiming {
  id: number;
  drum: string;
  stole: boolean;
  voices: number;
  // pointer event -> the worklet started the voice. Measured when the worklet's reply arrives, so it
  // also contains the reply's message delay: an upper bound.
  tapToRenderMs: number;
  eventToHandlerMs: number; // input delivery: event timeStamp -> strike() call
  handlerToRenderMs: number; // our pipeline: strike() call -> worklet started the voice (upper bound)
  baseLatencyMs: number; // browser buffering between the graph and the OS
  outputLatencyMs: number; // browser plus device output latency
  tapToHeardMs: number | null; // estimate from getOutputTimestamp, includes device output latency
}

// Main-thread side of the drum synthesizer: owns the AudioContext and the worklet node.
export class DrumAudio {
  onTiming: ((t: StrikeTiming) => void) | null = null;
  onStarted: ((s: StartedStrike) => void) | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { drum: string; t: number; sent: number }>();

  private constructor(
    readonly ctx: AudioContext,
    private readonly node: AudioWorkletNode,
    readonly analyser: AnalyserNode,
  ) {
    node.port.onmessage = (ev: MessageEvent<FromWorklet>) => this.handleStarted(ev.data);
  }

  static async create(): Promise<DrumAudio> {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(ctx, 'kac-drum', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    node.connect(ctx.destination);
    const analyser = new AnalyserNode(ctx, { fftSize: 2048 });
    node.connect(analyser);
    return new DrumAudio(ctx, node, analyser);
  }

  // Largest |sample| in the analyser's most recent window of output.
  outputPeak(buf: Float32Array<ArrayBuffer>): number {
    this.analyser.getFloatTimeDomainData(buf);
    let p = 0;
    for (const x of buf) p = Math.max(p, Math.abs(x));
    return p;
  }

  loadDrum(id: string, drum: DrumData): void {
    const rows = drum.rows.slice();
    const lambdas = drum.lambdas.slice();
    this.send({ type: 'drum', id, lambdas, rows, nModes: drum.nModes, nVertices: drum.nVertices }, [rows.buffer, lambdas.buffer]);
  }

  unloadDrum(id: string): void {
    this.send({ type: 'unload', id });
  }

  setParams(params: Partial<SynthParams>): void {
    this.send({ type: 'params', params });
  }

  // Audio-clock time (s) of the sample leaving the output at performance time perfMs.
  audioTimeAt(perfMs: number): number {
    const ts = this.ctx.getOutputTimestamp();
    if (ts.performanceTime && ts.contextTime !== undefined) return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
    return this.ctx.currentTime - (this.ctx.outputLatency ?? this.ctx.baseLatency ?? 0) + (perfMs - performance.now()) / 1000;
  }

  // eventTime: the triggering event's timeStamp (performance.now() time base). id: optional caller-chosen voice id.
  strike(drum: string, at: Location, velocity: number, eventTime = performance.now(), id = this.nextId++): number {
    if (this.ctx.state !== 'running') void this.ctx.resume();
    this.pending.set(id, { drum, t: eventTime, sent: performance.now() });
    this.send({ type: 'strike', id, drum, vertices: at.vertices, weights: at.weights, velocity });
    return id;
  }

  private send(m: ToWorklet, transfer: Transferable[] = []): void {
    this.node.port.postMessage(m, transfer);
  }

  private handleStarted(m: FromWorklet): void {
    const now = performance.now();
    const ts = this.ctx.getOutputTimestamp();
    for (const s of m.strikes) {
      this.onStarted?.(s);
      const p = this.pending.get(s.id);
      if (!p) continue;
      this.pending.delete(s.id);
      let heard: number | null = null;
      if (ts.performanceTime && ts.contextTime !== undefined) {
        heard = ts.performanceTime + (s.frame / this.ctx.sampleRate - ts.contextTime) * 1000 - p.t;
      }
      this.onTiming?.({
        id: s.id,
        drum: p.drum,
        stole: s.stole,
        voices: m.voices,
        tapToRenderMs: now - p.t,
        eventToHandlerMs: p.sent - p.t,
        handlerToRenderMs: now - p.sent,
        baseLatencyMs: (this.ctx.baseLatency ?? 0) * 1000,
        outputLatencyMs: (this.ctx.outputLatency ?? 0) * 1000,
        tapToHeardMs: heard,
      });
    }
  }
}
