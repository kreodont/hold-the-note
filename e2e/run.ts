// The whole path of two people on a phone, in real browsers, against the built server.
//   npm run e2e [-- chromium|webkit] [--shots DIR]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit, type BrowserContext, type Page } from 'playwright';
import { agentSite } from './agent-site.ts';

const freePort = () => new Promise<number>(done => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => done(port)); }); });
const args = process.argv.slice(2), shotsAt = args.indexOf('--shots'), shots = shotsAt >= 0 ? args[shotsAt + 1]! : 'e2e/out';
const engines = [chromium, webkit].filter(b => !args.some(a => a === 'chromium' || a === 'webkit') || args.includes(b.name()));
const tmp = mkdtempSync(join(tmpdir(), 'htn-e2e-')), PORT = await freePort(), ORIGIN = `http://localhost:${PORT}`;
mkdirSync(shots, { recursive: true });

const SONG = 'Название: Проба (альт)\n\n[Куплет]\nДо-ре-ми-фа\nC4 D4 E4 F4\n\nФа ми ре\nF4 E4 D4\n';
/** Sung C4 D4 E4 F4 E4 D4 with short breaths, looped by the browser as the microphone. */
function wav(): string {
  const rate = 48000, seq = [60, 62, 64, 65, 65, 64, 62], out: number[] = [];
  for (const m of seq) {
    const f = 440 * 2 ** ((m - 69) / 12), n = rate * 0.85;
    for (let i = 0; i < n; i++) { const t = i / rate, env = Math.min(1, i / 2000, (n - i) / 2000); out.push(env * (0.3 * Math.sin(2 * Math.PI * f * t) + 0.15 * Math.sin(4 * Math.PI * f * t) + 0.08 * Math.sin(6 * Math.PI * f * t))); }
    for (let i = 0; i < rate * 0.2; i++) out.push(0);
  }
  const b = Buffer.alloc(44 + out.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + out.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(out.length * 2, 40);
  out.forEach((v, i) => b.writeInt16LE(Math.round(v * 32000), 44 + i * 2));
  const file = join(tmp, 'mic.wav'); writeFileSync(file, b); return file;
}
const mic = wav();

async function scenario(engine: typeof chromium, width: number, height: number) {
  const tag = `${engine.name()}-${width}x${height}`, db = join(tmp, tag + '.db'), env = { ...process.env, HTN_DB: db, HTN_PORT: String(PORT), HTN_ORIGIN: ORIGIN };
  const invite = execFileSync('node', ['dist/server.mjs', 'invite-owner', 'Владелец'], { env, encoding: 'utf8' }).trim();
  const server = spawn('node', ['dist/server.mjs'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  let log = ''; server.stdout.on('data', d => { log += d; });
  while (!log.includes('started')) if (server.exitCode !== null) throw new Error('the server did not start'); else await new Promise(r => setTimeout(r, 50));
  const browser = await engine.launch(engine === chromium ? { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${mic}`] } : {});
  const problems: string[] = [];
  const device = async (size = { width, height }, extra: object = {}) => {
    const ctx: BrowserContext = await browser.newContext({ viewport: size, deviceScaleFactor: 2, isMobile: size.width < 600, hasTouch: size.width < 600, locale: 'ru-RU', ...extra });
    ctx.setDefaultTimeout(12_000);
    // WebKit has no fake microphone, so the same recording is played into a media stream instead.
    if (engine === webkit) await ctx.addInitScript(data => {
      const get = async () => {
        const c = new AudioContext(), src = c.createBufferSource(), to = c.createMediaStreamDestination();
        await c.resume();
        src.buffer = await c.decodeAudioData(Uint8Array.from(atob(data), x => x.charCodeAt(0)).buffer); src.loop = true; src.connect(to); src.start();
        return to.stream;
      };
      Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: get, enumerateDevices: async () => [], addEventListener() {} } });
    }, readFileSync(mic).toString('base64'));
    // Everything on its way to the speakers also goes to an analyser the test can read.
    await ctx.addInitScript(() => {
      const connect = AudioNode.prototype.connect as any, taps = new WeakMap<BaseAudioContext, AnalyserNode>();
      AudioNode.prototype.connect = function (this: AudioNode, to: any, ...rest: any[]) {
        if (to instanceof AudioDestinationNode && to.context instanceof AudioContext) {
          let tap = taps.get(to.context);
          if (!tap) { tap = to.context.createAnalyser(); taps.set(to.context, tap); connect.call(tap, to); (window as any).__tap = tap; }
          return connect.call(this, tap);
        }
        return connect.call(this, to, ...rest);
      } as any;
    });
    ctx.on('page', p => { p.on('pageerror', e => problems.push('pageerror ' + e.message)); p.on('console', m => { if (m.type() === 'error') problems.push('console ' + m.text()); }); });
    return ctx;
  };
  const shot = async (p: Page, name: string, full = false) => {
    await p.waitForTimeout(150);
    const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 0, `${name}: page is ${wide}px wider than the screen`);
    // The trainer itself keeps its original sizes; the new screens must be easy to tap.
    const small = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>('#view :is(button, summary, input)')].filter(e => e.offsetParent && e.getBoundingClientRect().height < 36).map(e => e.outerHTML.slice(0, 80)));
    assert.deepEqual(small, [], name + ': too small to tap');
    await p.screenshot({ path: join(shots, `${tag}-${name}.png`), fullPage: full });
  };
  const click = (p: Page, name: string) => p.getByRole('button', { name, exact: true }).first().click();
  const step = (s: string) => console.log(`${tag}: ${s}`);
  try {
    // 1. The owner opens the first invitation.
    const phone = await device(), me = await phone.newPage();
    const mine = (title: string) => me.locator('.item', { has: me.locator('.name', { hasText: title }) });
    await me.goto(invite);
    await me.getByText('Сохрани свою личную ссылку').waitFor();
    assert.ok(!me.url().includes('#i='), 'the invitation is gone from the address');
    const personal = await me.locator('input.link').inputValue();
    assert.match(personal, /#k=/); assert.equal(me.url(), personal, 'a bookmark made here is the personal link');
    await shot(me, '01-entered');
    await click(me, 'Мои песни');
    await me.getByText('Здесь будут твои песни').waitFor();
    assert.ok(!me.url().includes('#'), 'no key in the address elsewhere');
    await shot(me, '02-library-empty');
    step('entered by invitation');

    // 2. A newcomer connects an agent. Computer, a browser that has never seen the site.
    await click(me, 'Подключить агента');
    await me.getByText('1. Скопируй адрес').waitFor();
    await shot(me, '03-agent', true);
    assert.equal(await me.locator('input.link').first().inputValue(), ORIGIN + '/mcp');
    await click(me, '← Назад');
    const computer = await device({ width: 1280, height: 800 }), site = await agentSite(ORIGIN), agentPage = await computer.newPage();
    await agentPage.goto(site.home);
    const [popup] = await Promise.all([computer.waitForEvent('page'), agentPage.getByRole('button').click()]);
    await popup.getByText('Осталось войти').waitFor();
    await popup.getByLabel('Ссылка').fill('не то'); await click(popup, 'Войти');
    await popup.getByText('Это не похоже на приглашение').waitFor();
    await popup.getByLabel('Ссылка').fill(personal); await click(popup, 'Войти');
    await popup.getByRole('button', { name: 'Разрешить', exact: true }).waitFor();
    await shot(popup, '04-consent');
    await Promise.all([popup.waitForEvent('close'), click(popup, 'Разрешить')]);
    await agentPage.getByText('connected').waitFor();
    assert.ok(site.connected());
    step('agent connected from a browser that was not signed in, the popup kept its opener');

    // 3. The agent adds a song; it shows up on the phone by itself.
    const bad = await site.tool('add_song', { text: SONG.replace('C4 D4 E4 F4', 'C4 D4 E4') });
    assert.ok(!bad.ok && /4 слога и 3 ноты/.test(bad.text));
    const added = await site.tool('add_song', { text: SONG }); assert.ok(added.ok);
    await mine('Проба (альт)').waitFor({ timeout: 15_000 });
    await shot(me, '05-library');
    step('song added through MCP appeared on the open phone page');

    // 4. A key for agents without a sign-in page.
    await click(me, 'Подключить агента');
    await me.getByText('Подключён').first().waitFor();
    await me.getByText('Другой агент').click(); await click(me, 'Создать ключ');
    await me.getByText('Ключ показан один раз').waitFor();
    const key = await me.locator('input.link').nth(1).inputValue();
    assert.equal((await site.tool('list_songs', {}, key)).data.songs.length, 1);
    await shot(me, '06-agent-key', true);
    await click(me, '← Назад');
    step('agent key works');

    // 5. Notes typed by hand: mistakes, saving, editing, deleting.
    await click(me, 'Вписать ноты руками');
    const field = me.locator('textarea');
    await field.fill('Название: Своя\n\n[Куплет]\nЁ-лоч-ка\nC4 H4\n'); await click(me, 'Сохранить');
    await me.getByText('Строка 5: не понимаю ноту «H4»').waitFor();
    await me.getByText('3 слога и 2 ноты').waitFor();
    await shot(me, '07-mistakes');
    await field.fill('Название: Своя\n\n[Куплет]\nЁ-лоч-ка\nC4 D4 E4\n'); await click(me, 'Сохранить');
    await mine('Своя').waitFor();
    await mine('Своя').getByRole('button', { name: 'Изменить' }).click();
    assert.match(await field.inputValue(), /Ё-лоч-ка\nC4 D4 E4/);
    await field.fill((await field.inputValue()).replace('Своя', 'Своя новая')); await click(me, 'Сохранить');
    await mine('Своя новая').waitFor(); assert.equal(await me.locator('.name', { hasText: 'Своя' }).count(), 1);
    step('typed, corrected, edited');

    // 6. The connection breaks while saving: offline, then an answer lost after the server saved.
    await phone.setOffline(true);
    await mine('Своя новая').getByRole('button', { name: 'Изменить' }).click();
    await field.fill((await field.inputValue()).replace('Своя новая', 'Без связи')); await click(me, 'Сохранить');
    await mine('Без связи').getByText('ещё не отправлена').waitFor();
    await me.getByText('Нет связи. Песни сохранены').waitFor();
    await shot(me, '08-offline');
    problems.length = 0; // failed requests above are the point
    await phone.setOffline(false);
    await me.getByText('ещё не отправлена').waitFor({ state: 'detached', timeout: 15_000 });
    let lost = 0;
    await me.route('**/api/songs/*', async r => { if (r.request().method() === 'PUT' && !lost++) { await r.fetch(); await r.abort(); } else await r.continue(); });
    await mine('Без связи').getByRole('button', { name: 'Изменить' }).click();
    await field.fill((await field.inputValue()).replace('Без связи', 'Ответ потерян')); await click(me, 'Сохранить');
    await mine('Ответ потерян').waitFor();
    await me.reload(); await click(me, 'Мои песни');
    await mine('Ответ потерян').waitFor();
    await me.getByText('ещё не отправлена').waitFor({ state: 'detached', timeout: 15_000 });
    await me.unroute('**/api/songs/*');
    assert.equal(lost > 0, true); assert.equal((await site.tool('list_songs')).data.songs.length, 2, 'no duplicates');
    problems.length = 0;
    await mine('Ответ потерян').getByRole('button', { name: 'Удалить' }).click(); await mine('Ответ потерян').getByRole('button', { name: 'Точно удалить?' }).click();
    await mine('Ответ потерян').waitFor({ state: 'detached' });
    step('nothing lost or doubled when the connection broke; deleted');

    // 7. Singing with a fake microphone.
    await mine('Проба (альт)').getByRole('button', { name: 'Петь' }).click();
    await me.getByText('Проба (альт) · Куплет · фраза 1 из 2').waitFor();
    assert.ok(await me.locator('#start').evaluate(e => { const r = e.getBoundingClientRect(); return r.bottom <= innerHeight && r.top > 0; }), 'the main button is on the screen');
    await shot(me, '09-song');
    // The three sounds, the held note and tapping a syllable, measured at the speakers' input.
    const loud = () => me.evaluate(() => { const a = (window as any).__tap as AnalyserNode, b = new Float32Array(a.fftSize); a.getFloatTimeDomainData(b); return Math.sqrt(b.reduce((x, v) => x + v * v, 0) / b.length); });
    await me.locator('#settings summary').click();
    for (const [name, file] of [['tone', ''], ['piano', 'piano.mp3'], ['choir', 'choir.mp3']] as const) {
      await Promise.all([file ? me.waitForResponse(r => r.url().endsWith('/sounds/' + file) && r.status() === 200) : null, me.locator('#sound').selectOption(name)]);
      await me.waitForTimeout(file ? 1500 : 100);
      await me.locator('#play').hover(); await me.mouse.down(); await me.waitForTimeout(1500);
      const held = await loud(); await me.mouse.up(); await me.waitForTimeout(500); const after = await loud();
      assert.ok(held > 0.01 && after < 0.002, `${name}: held ${held}, released ${after}`);
    }
    await me.locator('#sound').selectOption('tone'); await me.locator('#settings summary').click();
    await me.locator('.chip').nth(2).click();
    assert.equal(await me.locator('.chip.skip').count(), 2); await me.locator('.chip').nth(0).click(); assert.equal(await me.locator('.chip.skip').count(), 0);
    step('tone, piano and choir sound while held; a syllable can be tapped');
    await me.locator('#start').click();
    await me.locator('.chip.done').nth(1).waitFor({ timeout: 20_000 });
    assert.equal(await me.locator('#start').innerText(), 'Стоп');
    await shot(me, '10-singing');
    await me.getByText('фраза 2 из 2').waitFor({ timeout: 40_000 });
    await me.locator('#start').click(); assert.equal(await me.locator('#start').innerText(), 'Начать');
    step('sang a phrase');

    // 8. The second person: invitation, then a shared song.
    await click(me, 'Мои песни'); await click(me, 'Приглашения');
    await me.getByLabel('Для кого приглашение').fill('Участник 2'); await click(me, 'Создать приглашение');
    const invite2 = await me.locator('input.link').inputValue();
    await shot(me, '11-people');
    await click(me, '← Назад');
    await mine('Проба (альт)').getByRole('button', { name: 'Поделиться' }).click(); await click(me, 'Ссылкой');
    await mine('Проба (альт)').locator('input.link').waitFor();
    const shared = await mine('Проба (альт)').locator('input.link').inputValue();
    await me.getByText('Выданные ссылки').waitFor();
    await me.waitForTimeout(11_000); // the list refreshes itself; an open panel must survive that
    assert.ok(await mine('Проба (альт)').locator('input.link').isVisible());
    await shot(me, '12-share');
    const phone2 = await device(), you = await phone2.newPage();
    await you.goto(shared);
    await you.getByText('Сначала войди').waitFor();
    await you.getByLabel('Ссылка').fill(invite2); await click(you, 'Войти');
    await you.getByText('Забрать себе и петь').waitFor();
    await shot(you, '13-accept');
    await click(you, 'Забрать себе и петь');
    await you.getByText('Проба (альт) · Куплет').waitFor();
    await click(you, 'Мои песни');
    assert.equal(await you.locator('.name', { hasText: 'Проба' }).count(), 1);
    assert.equal(await you.getByRole('button', { name: 'Приглашения' }).count(), 0, 'only the owner invites');
    step('second person entered and took the song');

    // 9. Revoked link, used invitation.
    const links = me.locator('.panel', { hasText: 'Выданные ссылки' });
    await links.getByRole('button', { name: 'Отключить' }).click(); await links.getByRole('button', { name: 'Точно отключить?' }).click();
    await links.waitFor({ state: 'hidden' });
    await you.goto('about:blank'); await you.goto(shared);
    await you.getByText('Ссылка не работает').waitFor();
    const stranger = await device(), third = await stranger.newPage();
    await third.goto(invite2);
    await third.getByText('По этому приглашению уже вошли').waitFor();
    problems.length = 0;

    // 10. A group.
    await click(me, 'Новая группа'); await me.getByLabel('Название группы').fill('Альты'); await click(me, 'Создать');
    const panel = me.locator('.panel', { hasText: 'Группа «Альты»' });
    await panel.waitFor();
    await mine('Проба (альт)').first().getByRole('button', { name: 'Поделиться' }).click(); await click(me, 'Группе «Альты»');
    await panel.getByText('Проба (альт)').waitFor();
    await panel.getByRole('button', { name: 'Участники и ссылка' }).click();
    const groupLink = await panel.locator('input.link').inputValue();
    await shot(me, '14-group', true);
    await you.goto('about:blank'); await you.goto(groupLink);
    await click(you, 'Вступить');
    await you.getByText('Группа «Альты»').waitFor(); await you.getByText('2 участника').waitFor();
    step('group works');

    // 11. The key: changing it cuts the old link and the agent off; the library survives; back button.
    await click(me, 'Мой ключ'); await shot(me, '15-key', true);
    await me.goBack(); await me.getByRole('heading', { name: 'Мои песни' }).waitFor();
    await me.goForward(); await me.getByText('Если ссылку увидел чужой').waitFor();
    await click(me, 'Сменить ключ'); await click(me, 'Точно сменить?');
    await me.waitForFunction(old => location.href !== old && location.hash.startsWith('#k='), personal);
    const personal2 = me.url();
    assert.ok(!(await site.tool('list_songs')).ok, 'the agent is off');
    await third.goto('about:blank'); await third.goto(personal);
    await third.getByText('Этот ключ больше не подходит').waitFor();
    await third.goto('about:blank'); await third.goto(personal2);
    await third.locator('.name', { hasText: 'Проба (альт)' }).first().waitFor();
    step('key changed, second device entered with the personal link');

    // 12. Telegram's own window.
    const tg = await device(undefined, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148' }), inTg = await tg.newPage();
    await inTg.goto(invite2); await inTg.getByText('открылась внутри другого приложения').waitFor();
    await shot(inTg, '16-telegram');
    site.stop();
    for (const secret of [personal, personal2, key, shared]) assert.ok(!log.includes(secret.split('=').at(-1)!), 'a secret is in the log');
    assert.ok(!/Проба|Альты/.test(log));
    const real = problems.filter(p => !/40[0-9]|Load failed|ERR_|Refused to apply a stylesheet/.test(p)); // the last one is Playwright's own style for screenshots
    assert.deepEqual(real, []);
    console.log(`${tag}: ALL PASSED, server memory ${Math.round(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(server.pid)], { encoding: 'utf8' })) / 1024)} MB`);
  } catch (e) {
    for (const [i, p] of browser.contexts().flatMap(c => c.pages()).entries()) await p.screenshot({ path: join(shots, `FAIL-${tag}-${i}.png`) }).catch(() => {});
    console.error(tag, 'console:', problems); throw e;
  } finally { await browser.close(); if (server.exitCode === null) { server.kill(); await new Promise(r => server.on('exit', r)); } }
}
try { for (const engine of engines) for (const [w, h] of ([[390, 844], [375, 641]] as const).filter(([w]) => !args.includes('390') && !args.includes('375') || args.includes(String(w)))) await scenario(engine, w, h); }
finally { rmSync(tmp, { recursive: true, force: true }); }
