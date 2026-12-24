// The only way the checks start a browser: nothing they play may reach the speakers of the person at the
// computer. Chromium is muted; in every engine whatever goes to the speakers passes a gain of zero first.
// Tests listen before it, at window.__tap, and window.__out shows what is left after it.
import { readFileSync } from 'node:fs';
import { chromium, webkit, type Browser } from 'playwright';
import { fakeMicrophone } from './mic.ts';

function silence() {
  const connect = AudioNode.prototype.connect as any, taps = new WeakMap<BaseAudioContext, AnalyserNode>(), w = window as any;
  AudioNode.prototype.connect = function (this: AudioNode, to: any, ...rest: any[]) {
    if (!(to instanceof AudioDestinationNode) || to.context instanceof OfflineAudioContext) return connect.call(this, to, ...rest);
    let tap = taps.get(to.context);
    if (!tap) {
      const mute = to.context.createGain(), out = to.context.createAnalyser();
      tap = to.context.createAnalyser(); taps.set(to.context, tap);
      mute.gain.value = 0; connect.call(tap, mute); connect.call(mute, out); connect.call(out, to);
      w.__tap = tap; w.__out = out;
    }
    connect.call(this, tap); return to;
  } as any;
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { this.muted = true; this.volume = 0; return play.call(this); };
}

/** `mic` is a wav file heard instead of the microphone. */
export async function launch(engine: typeof chromium, mic: string): Promise<Browser> {
  const browser = await engine.launch(engine === chromium ? { args: ['--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${mic}`] } : {});
  const make = browser.newContext.bind(browser);
  browser.newContext = async options => {
    const ctx = await make(options);
    await ctx.addInitScript(silence);
    if (engine === webkit) await ctx.addInitScript(fakeMicrophone, readFileSync(mic).toString('base64'));
    return ctx;
  };
  browser.newPage = async options => (await browser.newContext(options)).newPage();
  return browser;
}
