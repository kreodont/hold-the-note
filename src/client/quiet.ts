/** Notices that nobody has been singing for a while, so that a forgotten microphone turns itself off. */
export const QUIET_MS = 30_000;
const VOICE_MS = 150; // shorter blips are the room, not a voice

export class Quiet {
  private since: number;
  private voice: number | null = null;

  constructor(now: number) { this.since = now; }

  /** Any sign of life besides the voice: a tap, a sample sounding. */
  alive(now: number) { this.since = now; }
  /** Every look at the microphone: whether a pitch is heard. */
  heard(pitch: boolean, now: number) {
    if (!pitch) { this.voice = null; return; }
    this.voice ??= now;
    if (now - this.voice >= VOICE_MS) this.since = now;
  }
  over(now: number) { return now - this.since >= QUIET_MS; }
}
