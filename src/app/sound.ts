import { DrumAudio, type StrikeTiming } from '../audio/drumAudio';
import type { DrumData } from '../audio/dsp/modal';
import type { Location } from '../geom/locate';
import { VisualVoices } from '../visual/voices';

// Audio that starts on the first user gesture (browsers block audio before one). Drums loaded before that are kept
// and handed to the synthesizer when it starts; until then the visuals stay still.
export class Sound {
  audio: DrumAudio | null = null;
  visual: VisualVoices | null = null;
  sent = 0;
  readonly taps: StrikeTiming[] = [];
  private starting: Promise<void> | null = null;
  private readonly loaded = new Map<string, DrumData>();

  start(): Promise<void> {
    this.starting ??= (async () => {
      const a = await DrumAudio.create();
      const v = new VisualVoices(a.ctx.sampleRate);
      a.onStarted = (s) => v.started(s);
      a.onTiming = (t) => this.taps.push(t);
      for (const [id, d] of this.loaded) {
        a.loadDrum(id, d);
        v.loadDrum(id, d);
      }
      this.audio = a;
      this.visual = v;
    })();
    if (this.audio && this.audio.ctx.state !== 'running') void this.audio.ctx.resume();
    return this.starting;
  }

  load(id: string, data: DrumData): void {
    this.loaded.set(id, data);
    this.audio?.loadDrum(id, data);
    this.visual?.loadDrum(id, data);
  }

  unload(id: string): void {
    if (!this.loaded.delete(id)) return;
    this.audio?.unloadDrum(id);
    this.visual?.unloadDrum(id);
  }

  async strike(id: string, hit: Location, velocity: number, time = performance.now()): Promise<void> {
    await this.start();
    this.sent++;
    this.visual!.prepare(this.sent, id, hit.vertices, hit.weights, velocity);
    this.audio!.strike(id, hit, velocity, time, this.sent);
  }

  time(now: number): number {
    return this.audio ? this.audio.audioTimeAt(now) : now / 1000;
  }

  // Mode coefficients of a drum at audio time t; returns the loudness level (0 when silent or not started).
  coefficients(id: string, t: number, out: Float32Array): number {
    if (!this.visual) {
      out.fill(0);
      return 0;
    }
    return this.visual.coefficients(id, t, out);
  }

  // Per-mode envelopes of a drum's ringing voices (zero before audio starts).
  envelopes(id: string, t: number, out: Float32Array): void {
    if (this.visual) this.visual.drumEnvelopes(id, t, out);
    else out.fill(0);
  }

  prune(t: number): void {
    this.visual?.prune(t);
  }
}
