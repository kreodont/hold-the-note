// Holding the note button starts the recording on the chosen syllable; a short press only plays.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import { launch } from './browser.ts';
import { wav } from './mic.ts';
import { startApp } from './start.ts';

const args = process.argv.slice(2), engines = [chromium, webkit].filter(b => !args.some(a => a === 'chromium' || a === 'webkit') || args.includes(b.name()));
const tmp = mkdtempSync(join(tmpdir(), 'htn-hold-')), mic = wav(join(tmp, 'mic.wav'), 1, 60, [65], 4); // F4, the fourth syllable
try {
  await Promise.all(engines.map(async engine => {
    const { server, invite } = await startApp('dist', join(tmp, engine.name() + '.db')), browser = await launch(engine, mic);
    try {
      const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      p.setDefaultTimeout(8000);
      await p.goto(invite); await p.getByRole('button', { name: 'Петь →' }).click(); await p.locator('#modeSong').click();
      const button = () => p.locator('#start').textContent(), classes = () => p.locator('.chip').evaluateAll(c => c.slice(0, 5).map(e => e.className));
      const loud = () => p.evaluate(() => { const b = new Float32Array(2048); (window as any).__tap.getFloatTimeDomainData(b); return Math.max(...b.map(Math.abs)); });
      await p.locator('#chips .chip').nth(3).click();
      await p.locator('#play').click(); await p.waitForTimeout(700);
      assert.equal(await button(), 'Начать', 'a short press does not record');
      const box = (await p.locator('#play').boundingBox())!;
      await p.mouse.move(box.x + 20, box.y + 20); await p.mouse.down();
      await p.waitForFunction(() => document.querySelector('#start')!.textContent === 'Стоп');
      assert.ok(await loud() > 0.01, 'the held note goes on when the recording starts');
      await p.waitForFunction(() => document.querySelectorAll('.chip')[3]!.className === 'chip done');
      assert.deepEqual(await classes(), ['chip skip', 'chip skip', 'chip skip', 'chip done', 'chip now'], 'recording goes on from the chosen syllable');
      await p.mouse.up(); await p.waitForTimeout(500);
      assert.ok(await loud() < 0.002); assert.equal(await button(), 'Стоп', 'recording goes on after the finger is lifted');
      await p.mouse.down(); await p.waitForTimeout(500); assert.equal(await button(), 'Стоп'); await p.mouse.up();
      await p.locator('#start').click(); assert.equal(await button(), 'Начать');
      // The last phrase of the song has been sung: its last note, the one that sounds, can be sung again.
      await p.mouse.move(0, 0); await p.locator('#phrase').evaluate((e: HTMLSelectElement) => { e.value = '4'; e.dispatchEvent(new Event('change')); });
      const over = () => p.waitForFunction(() => /Фраза спета/.test(document.querySelector('#songMsg')!.textContent!), undefined, { timeout: 12_000 });
      await p.locator('#start').click(); await p.waitForFunction(() => document.querySelector('#start')!.textContent === 'Стоп');
      await p.locator('#chips .chip').nth(3).click(); await over(); await p.locator('#start').click();
      const again = (await p.locator('#play').boundingBox())!;
      await p.mouse.move(again.x + 20, again.y + 20); await p.mouse.down(); await p.waitForFunction(() => document.querySelector('#start')!.textContent === 'Стоп');
      assert.equal(await p.locator('.chip').nth(3).getAttribute('class'), 'chip now', 'a finished phrase waits for its last note'); await over(); await p.mouse.up();
      console.log(`${engine.name()}: holding the note starts the recording in place`);
    } finally { await browser.close(); server.kill(); }
  }));
} finally { rmSync(tmp, { recursive: true, force: true }); }
