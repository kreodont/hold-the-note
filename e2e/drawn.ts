// A note drawn out after it has counted is not a mistake: every note of the shared song is sung in tune for 1.5 s.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import { launch } from './browser.ts';
import { wav } from './mic.ts';
import { startApp } from './start.ts';

const args = process.argv.slice(2), engines = [chromium, webkit].filter(b => !args.some(a => a === 'chromium' || a === 'webkit') || args.includes(b.name()));
const tmp = mkdtempSync(join(tmpdir(), 'htn-drawn-')), mic = wav(join(tmp, 'mic.wav'), 6, 60, [60, 60, 60, 65, 65, 65], 1.5);
try {
  await Promise.all(engines.map(async engine => {
    const { server, invite } = await startApp('dist', join(tmp, engine.name() + '.db')), browser = await launch(engine, mic);
    try {
      const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await p.goto(invite); await p.getByRole('button', { name: 'Петь →' }).click(); await p.locator('#modeSong').click();
      const number = async (id: string) => parseFloat((await p.locator(id).textContent())!.replace(',', '.'));
      await p.locator('#start').click();
      await p.waitForFunction(() => document.querySelectorAll('.chip.done').length === 6, undefined, { timeout: 20_000 });
      await p.waitForTimeout(1200);
      const inside = await number('#rIn'), best = await number('#rBest'), off = await number('#rDev');
      console.log(`${engine.name()}: in the corridor ${inside}%, best ${best} s, off by ${off} cents`);
      assert.ok(inside >= 97 && best >= 1.3 && best < 1.7 && off <= 5);
      assert.equal(await p.locator('.chip.done').count(), 6, 'one long note does not count for the next one');
    } finally { await browser.close(); server.kill(); }
  }));
} finally { rmSync(tmp, { recursive: true, force: true }); }
