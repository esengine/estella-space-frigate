// The dry dock: asked for with Y, the glass is put away, the camera goes round her in the hall and each view is
// photographed to output/space-frigate/showroom, at the level a desktop is given (SHOWROOM_LEVEL low | medium | high
// asks for another); asked for again she is back at the helm with the hall switched off.
//   node examples/space-frigate/tools/check-showroom.mjs
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { serveHost } from '../../../tools/lib/staticServer.mjs';

const root = path.resolve('output/space-frigate'), level = process.env.SHOWROOM_LEVEL ?? 'auto', out = path.join(root, process.env.SHOWROOM_OUT ?? 'showroom');
const angle = process.platform === 'win32' ? 'd3d11' : process.platform === 'darwin' ? 'metal' : 'swiftshader';
await mkdir(out, { recursive: true });
const server = await serveHost(path.join(root, 'web'));
const browser = await chromium.launch({ headless: true, args: [`--use-angle=${angle}`, '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const problems = [], findings = [];
const expect = (what, ok, detail) => { findings.push({ what, ok, detail }); if (!ok) problems.push(`${what}: ${JSON.stringify(detail)}`); };
try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => problems.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text().slice(0, 300)); });
    // SHOWROOM_OFF names effects to leave out (ssr,voxelGI), to see what each one gives the picture; SHOWROOM_SUN flips the sun.
    const off = (process.env.SHOWROOM_OFF ?? '').split(',').filter(Boolean);
    if (level !== 'auto' || off.length) await page.addInitScript(([mode, skipped]) => { try { localStorage.setItem('space-frigate:graphics', JSON.stringify({ mode, off: skipped })); } catch { /* no storage */ } }, [level === 'auto' ? 'high' : level, off]);
    await page.goto(`http://127.0.0.1:${server.address().port}/?headless&seed=7`, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => window.__estellaCooked?.facts().ready, null, { timeout: 600000 });
    await page.waitForFunction(() => window.__spaceHud?.ready || window.__spaceHud?.error, null, { timeout: 120000 });
    await page.waitForLoadState('networkidle', { timeout: 120000 }).catch(() => {});
    await page.evaluate(() => window.__estellaCooked.setPaused(true));
    const step = (n) => page.evaluate((frames) => window.__estellaCooked.step(frames), n);
    const tap = async (key) => { await page.keyboard.down(key); await step(1); await page.keyboard.up(key); await step(1); };
    const seen = () => page.evaluate(() => ({ ...window.__spaceHud.showroom, level: globalThis.__spaceGraphics?.level, scale: globalThis.__spaceGraphics?.scale, eyeY: window.__estellaCooked.facts().camY, draws: window.__estellaCooked.drawn().drawCalls }));
    await step(180);
    const sea = await seen();
    expect('at sea the hall is switched off and the camera is with her', !sea.on && Math.abs(sea.eyeY) < 500, sea);
    // SHOWROOM_SUN (x,y,z the way its light travels), SHOWROOM_LAMPS and SHOWROOM_SKY try another light on the hall.
    await page.evaluate(([sun, lamps, sky]) => {
        const light = window.__spaceHud.dockLight;
        if (sun) light.sun = sun.split(',').map(Number);
        if (lamps) light.lamps = Number(lamps);
        if (sky) light.sky = Number(sky);
    }, [process.env.SHOWROOM_SUN ?? '', process.env.SHOWROOM_LAMPS ?? '', process.env.SHOWROOM_SKY ?? '']);
    await tap('KeyY');
    await step(30);
    const first = await seen();
    expect('asked for, the camera is in the dry dock, far above the field', first.on && first.eyeY > 8000 && first.shot === 0, first);
    const names = [];
    for (let shot = 0; shot < 5; shot++) {
        // To the end of each view, where the camera has come to rest and what is gathered over frames has had them.
        await step(shot === 0 ? 528 : 540);
        const now = await seen();
        names.push(now.name);
        await page.screenshot({ path: path.join(out, `${level}-${shot + 1}-${now.name.toLowerCase().replace(/[^a-z]+/g, '-')}.png`), timeout: 60000 });
    }
    expect('each of the five views comes up in turn', new Set(names).size === 5, names);
    await tap('KeyY');
    await step(60);
    const back = await seen();
    expect('asked for again she is back at the helm, the hall switched off', !back.on && Math.abs(back.eyeY) < 500 && back.draws <= sea.draws + 4, { back, sea });
    await page.screenshot({ path: path.join(out, `${level}-0-back.png`), timeout: 60000 });
} catch (err) {
    problems.push(String(err?.stack ?? err));
} finally {
    await browser.close();
    server.close();
}
console.log(JSON.stringify({ findings, problems: [...new Set(problems)] }, null, 1));
if (problems.length > 0) process.exitCode = 1;
