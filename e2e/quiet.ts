// A forgotten recording stops by itself: three seconds of voice, then silence. Takes real time.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import { launch } from './browser.ts';
import { wav } from './mic.ts';
import { enter, startApp } from './start.ts';

const args = process.argv.slice(2), engines = [chromium, webkit].filter(b => !args.some(a => a === 'chromium' || a === 'webkit') || args.includes(b.name()));
const tmp = mkdtempSync(join(tmpdir(), 'htn-quiet-')), mic = wav(join(tmp, 'mic.wav'), 3, 60);
try {
  await Promise.all(engines.map(async engine => {
    const { server, origin, invite } = await startApp('dist', join(tmp, engine.name() + '.db')), browser = await launch(engine, mic);
    try {
      const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await p.context().addInitScript(...await enter(origin, invite));
      await p.goto(origin);
      const button = p.locator('#start');
      await button.click();
      await p.waitForFunction(() => document.querySelector('#start')!.textContent === 'Стоп');
      const began = Date.now();
      await p.waitForTimeout(27_000);
      assert.equal(await button.textContent(), 'Стоп', 'still recording while the silence is short');
      await p.waitForFunction(() => document.querySelector('#start')!.textContent === 'Начать', undefined, { timeout: 15_000 });
      const took = (Date.now() - began) / 1000;
      assert.ok(took > 29.5 && took < 36, `stopped after ${took} s`);
      assert.match((await p.locator('#songMsg').textContent())!, /было тихо/);
      assert.notEqual(await p.locator('#rTotal').textContent(), '0,0', 'the result stays');
      console.log(`${engine.name()}: stopped by itself after ${took.toFixed(1)} s`);
    } finally { await browser.close(); server.kill(); }
  }));
} finally { rmSync(tmp, { recursive: true, force: true }); }
