// The sea anchorage: asked for with I, space is put away, the engine's ground and water come up under a day sky, and the
// camera goes round her at anchor. Each view is photographed to output/space-frigate/anchorage at the level a desktop is
// given (ANCHORAGE_LEVEL low | medium | high asks for another); asked for again she is back at the helm.
//   node examples/space-frigate/tools/check-anchorage.mjs
// ANCHORAGE_WEATHER holds one of the engine's skies (clear, overcast, rain, storm); ANCHORAGE_SHOTS is JSON laid over the
// views ({"2":{"from":[..],"to":[..],"at":[..]}}) and ANCHORAGE_LOOK JSON laid over its light, to try a camera or a sun before it is
// written down; ANCHORAGE_ONLY photographs one view and stops there.
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { serveHost } from '../../../tools/lib/staticServer.mjs';

const root = path.resolve('output/space-frigate'), level = process.env.ANCHORAGE_LEVEL ?? 'auto', out = path.join(root, process.env.ANCHORAGE_OUT ?? 'anchorage');
const angle = process.platform === 'win32' ? 'd3d11' : process.platform === 'darwin' ? 'metal' : 'swiftshader';
const only = process.env.ANCHORAGE_ONLY ? Number(process.env.ANCHORAGE_ONLY) : -1;
await mkdir(out, { recursive: true });
const server = await serveHost(path.join(root, 'web'));
const browser = await chromium.launch({ headless: true, args: [`--use-angle=${angle}`, '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const problems = [], findings = [];
const expect = (what, ok, detail) => { findings.push({ what, ok, detail }); if (!ok) problems.push(`${what}: ${JSON.stringify(detail)}`); };
try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => problems.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text().slice(0, 300)); else if (process.env.ANCHORAGE_SAID && /shader|compil|link|program/i.test(m.text())) console.log('SAID', m.text().slice(0, 600)); });
    if (level !== 'auto') await page.addInitScript((mode) => { try { localStorage.setItem('space-frigate:graphics', JSON.stringify({ mode, off: [] })); } catch { /* no storage */ } }, level);
    await page.goto(`http://127.0.0.1:${server.address().port}/?headless&seed=7`, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => window.__estellaCooked?.facts().ready, null, { timeout: 600000 });
    await page.waitForFunction(() => window.__spaceHud?.ready || window.__spaceHud?.error, null, { timeout: 120000 });
    await page.waitForLoadState('networkidle', { timeout: 120000 }).catch(() => {});
    await page.evaluate(() => window.__estellaCooked.setPaused(true));
    const step = (n) => page.evaluate((frames) => window.__estellaCooked.step(frames), n);
    const tap = async (key) => { await page.keyboard.down(key); await step(1); await page.keyboard.up(key); await step(1); };
    const seen = () => page.evaluate(() => ({ ...window.__spaceHud.showroom, level: globalThis.__spaceGraphics?.level, eyeY: window.__estellaCooked.facts().camY, draws: window.__estellaCooked.drawn().drawCalls }));
    await step(180);
    const before = await seen();
    expect('on the voyage the anchorage is switched off and the camera is with her', !before.on && Math.abs(before.eyeY) < 500, before);
    await page.evaluate(([weather, shots, look]) => {
        if (weather) window.__spaceHud.seaLook.force = weather;
        Object.assign(window.__spaceHud.seaLook, look ? JSON.parse(look) : {});
        for (const [index, over] of Object.entries(shots ? JSON.parse(shots) : {})) Object.assign(window.__spaceHud.seaShots[Number(index)], over);
    }, [process.env.ANCHORAGE_WEATHER ?? '', process.env.ANCHORAGE_SHOTS ?? '', process.env.ANCHORAGE_LOOK ?? '']);
    const began = Date.now();
    await tap('KeyI');
    await step(30);
    const first = await seen();
    expect('asked for, the camera is over the anchorage, far above the field, and the picture is veiled while the sea is made', first.on && first.place === 'anchorage' && first.eyeY > 20000 && first.veil === 1, first);
    // The sea is made over frames and by workers: stepped until the veil is off, with what was left to make as it went.
    const left = [];
    let waited = 30;
    for (; Date.now() - began < 150000 && (await seen()).veil > 0; waited += 30) { await step(30); left.push((await seen()).making); if (process.env.ANCHORAGE_WAIT) console.log('WAIT', ((Date.now() - began) / 1000).toFixed(1), (await seen()).waiting); await new Promise((r) => setTimeout(r, 50)); }
    expect('the sea is made, with nothing left to make, and the veil lifted', (await seen()).veil === 0 && (await seen()).making === 0, { frames: waited, left: left.slice(-8), last: (await seen()).waiting });
    findings.push({ what: 'frames and seconds until the sea was made', ok: true, detail: { frames: waited, seconds: Math.round((Date.now() - began) / 100) / 10, last: (await seen()).waiting } });
    expect('the views start from the first once it is shown', (await seen()).shot === 0, await seen());
    const names = [], heaves = [];
    for (let shot = 0; shot < (only < 0 ? first.shots : only + 1); shot++) {
        // Half way through each view and near its end, where the camera has all but come to rest. By the views' own clock: a frame
        // stepped is as long as it took to draw.
        for (const [part, seconds] of [['a', 4.5], ['b', 8.5]]) {
            let now = await seen();
            for (let tries = 0; tries < 400 && (now.shot < shot || (now.shot === shot && now.into < seconds)); tries++) { await step(6); now = await seen(); }
            if (now.shot !== shot) { problems.push(`view ${shot + 1} was over before it could be photographed at ${seconds} s`); break; }
            if (part === 'b') names.push(now.name);
            if (process.env.ANCHORAGE_LINE && now.line?.length) console.log('LINE', part, JSON.stringify(now.line));
            heaves.push(now.heave);
            if (only < 0 || only === shot) await page.screenshot({ path: path.join(out, `${level}-${shot + 1}${part}-${now.name.toLowerCase().replace(/[^a-z]+/g, '-')}.png`), timeout: 60000 });
        }
    }
    const last = await seen();
    expect('each view comes up in turn', new Set(names).size === (only < 0 ? first.shots : only + 1), names);
    // At the low level the waves are in the shading only and the surface is flat: there is a height to ask, and it does not move.
    expect('the sea is there to be asked its height, and she rides it', last.afloat === 1 && (last.level === 'low' || Math.max(...heaves) - Math.min(...heaves) > 0.02), { afloat: last.afloat, heaves: heaves.map((h) => Number(h.toFixed(2))) });
    // Left by the button on the glass, as a hand with no keyboard leaves.
    await page.evaluate(() => { window.__spaceHud.showroom.asked = 'anchorage'; });
    await step(60);
    const back = await seen();
    expect('asked for again she is back at the helm, the anchorage switched off', !back.on && Math.abs(back.eyeY) < 500 && back.draws <= before.draws + 8, { back, before });
    await page.screenshot({ path: path.join(out, `${level}-0-back.png`), timeout: 60000 });
    if (process.env.ANCHORAGE_AGAIN) {
        // A second visit, to see what the first one left ready.
        const again = Date.now();
        await tap('KeyI');
        let frames = 0;
        for (; Date.now() - again < 150000; frames += 30) { await step(30); const now = await seen(); if (now.on && now.veil === 0) break; await new Promise((r) => setTimeout(r, 50)); }
        findings.push({ what: 'seconds a second visit waited for the sea', ok: true, detail: { seconds: Math.round((Date.now() - again) / 100) / 10, frames } });
        await page.screenshot({ path: path.join(out, `${level}-again.png`), timeout: 60000 });
    }
    findings.push({ what: 'seconds the visit took on this machine', ok: true, detail: Math.round((Date.now() - began) / 1000) });
} catch (err) {
    problems.push(String(err?.stack ?? err));
} finally {
    await browser.close();
    server.close();
}
console.log(JSON.stringify({ findings, problems: [...new Set(problems)] }, null, 1));
if (problems.length > 0) process.exitCode = 1;
