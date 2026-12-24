// The phrase sample leads: it starts from the first syllable wherever the singer was, and while recording
// the note to sing follows the one that sounds.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit, type Page } from 'playwright';
import { launch } from './browser.ts';
import { wav } from './mic.ts';
import { enter, startApp } from './start.ts';

const args = process.argv.slice(2), engines = [chromium, webkit].filter(b => !args.some(a => a === 'chromium' || a === 'webkit') || args.includes(b.name()));
const tmp = mkdtempSync(join(tmpdir(), 'htn-follow-')), mic = wav(join(tmp, 'mic.wav'), 0, 60);
const now = (p: Page) => p.evaluate(() => [...document.querySelectorAll('#chips .chip')].findIndex(e => e.classList.contains('now')));
try {
  await Promise.all(engines.map(async engine => {
    const { server, origin, invite } = await startApp('dist', join(tmp, engine.name() + '.db')), browser = await launch(engine, mic);
    try {
      const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await p.context().addInitScript(...await enter(origin, invite));
      await p.goto(origin);
      await p.locator('#modeNote').click(); await p.locator('#modeSong').click(); // from a single note back to the song
      await p.locator('#chips .chip').nth(4).click();
      assert.equal(await now(p), 4);
      await p.locator('#play').click(); await p.locator('#playPhrase').click();
      assert.equal(await now(p), 0, 'not recording: back to the first note');
      await p.waitForTimeout(1500);
      assert.equal(await now(p), 0, 'not recording: the place stays');
      await p.locator('#chips .chip').nth(4).click();
      await p.locator('#start').click();
      await p.waitForFunction(() => document.querySelector('#start')!.textContent === 'Стоп');
      await p.locator('#chips .chip').nth(4).click();
      await p.locator('#playPhrase').click();
      assert.equal(await now(p), 0, 'recording: from the first note');
      const seen: number[] = [], t0 = Date.now();
      while (Date.now() - t0 < 9000 && seen.at(-1) !== 9) { const k = await now(p); if (k !== seen.at(-1)) seen.push(k); await p.waitForTimeout(40); }
      assert.deepEqual(seen, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 'the note to sing follows the sample');
      const took = (Date.now() - t0) / 1000;
      assert.ok(took > 5.4 && took < 7.2, `nine notes in ${took} s`); // 9 × (0.625 + 0.05)
      await p.locator('#playPhrase').click(); await p.waitForTimeout(900); await p.locator('#chips .chip').nth(2).click(); await p.locator('#play').click();
      await p.waitForTimeout(1500);
      assert.equal(await now(p), 2, 'another sample ends the lead');
      await p.locator('#playPhrase').click(); await p.waitForTimeout(900); await p.locator('#chips .chip').nth(6).click();
      await p.waitForTimeout(1500);
      assert.equal(await now(p), 6, 'a tap on a syllable ends the lead');
      const heard = () => p.evaluate(() => { const b = new Float32Array(2048); (window as any).__tap.getFloatTimeDomainData(b); return Math.max(...b.map(Math.abs)); });
      await p.locator('#playPhrase').click(); await p.waitForTimeout(400); assert.ok(await heard() > 0.01, 'the phrase sounds');
      await p.locator('#restartPhrase').click(); await p.waitForTimeout(300);
      assert.ok(await heard() < 0.002, 'starting over silences the phrase');
      await p.waitForTimeout(1000); assert.ok(await heard() < 0.002); assert.equal(await now(p), 0);
      console.log(`${engine.name()}: the singer follows the phrase`);
    } finally { await browser.close(); server.kill(); }
  }));
} finally { rmSync(tmp, { recursive: true, force: true }); }
