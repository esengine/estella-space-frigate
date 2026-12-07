// What each system costs a frame at a phone's CPU speed: the web export under way at the level a phone is given, the
// page's CPU slowed, the game stepped a frame at a time and the engine asked what that frame's systems and scopes cost.
// The same frames are stepped every run (the voyage is seeded), so two runs can be laid side by side.
//   node examples/space-frigate/tools/measure-systems.mjs
// SYSTEMS_DIR is the export, SYSTEMS_FRAMES how many frames, SYSTEMS_RATE the slowdown, SYSTEMS_TOP how many rows.
import { chromium } from 'playwright';
import path from 'node:path';
import { serveHost } from '../../../tools/lib/staticServer.mjs';
import { slowCpu } from '../../../tools/lib/phoneCpu.mjs';

const dir = path.resolve(process.env.SYSTEMS_DIR ?? 'output/space-frigate/web');
const frames = Number(process.env.SYSTEMS_FRAMES ?? 240), rate = Number(process.env.SYSTEMS_RATE ?? 5), top = Number(process.env.SYSTEMS_TOP ?? 14);
const angle = process.platform === 'win32' ? 'd3d11' : process.platform === 'darwin' ? 'metal' : 'swiftshader';
const server = await serveHost(dir);
const browser = await chromium.launch({ headless: true, args: [`--use-angle=${angle}`, '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
try {
    const page = await browser.newPage({ viewport: { width: 800, height: 360 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
    await page.addInitScript(() => { try { localStorage.setItem('space-frigate:graphics', JSON.stringify({ mode: 'low', off: [] })); } catch { /* no storage */ } });
    await page.goto(`http://127.0.0.1:${server.address().port}/?headless&seed=7`, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => window.__estellaCooked?.facts().ready, null, { timeout: 600000 });
    await page.waitForFunction(() => window.__spaceHud?.ready || window.__spaceHud?.error, null, { timeout: 120000 });
    await page.waitForLoadState('networkidle', { timeout: 120000 }).catch(() => {});
    await page.evaluate(() => window.__estellaCooked.setPaused(true));
    const step = (n) => page.evaluate((count) => window.__estellaCooked.step(count), n);
    await step(120);
    for (let i = 0; i < 3; i++) { await page.keyboard.down('KeyW'); await step(1); await page.keyboard.up('KeyW'); await step(1); }
    await step(600);
    await slowCpu(page, rate);
    await page.evaluate(() => window.__estellaCooked.costs());
    await step(30);
    const sums = await page.evaluate(async (count) => {
        const hook = window.__estellaCooked, systems = {}, scopes = {};
        let total = 0;
        for (let i = 0; i < count; i++) {
            const from = performance.now();
            await hook.step(1);
            total += performance.now() - from;
            const costs = hook.costs();
            for (const s of costs.systems) systems[s.name] = (systems[s.name] ?? 0) + s.ms;
            for (const s of costs.scopes) scopes[`${s.system} > ${s.name}`] = (scopes[`${s.system} > ${s.name}`] ?? 0) + s.ms;
        }
        return { systems, scopes, total };
    }, frames);
    const rows = (of) => Object.entries(of).map(([name, ms]) => [name, ms / frames]).sort((a, b) => b[1] - a[1]);
    const systems = rows(sums.systems), scopes = rows(sums.scopes);
    console.log(`CPU slowed x${rate}, low level, ${frames} frames under way: a stepped frame ${(sums.total / frames).toFixed(2)} ms, its systems ${systems.reduce((s, r) => s + r[1], 0).toFixed(2)} ms`);
    console.log('systems, ms a frame:');
    for (const [name, ms] of systems.slice(0, top)) console.log(`  ${ms.toFixed(2).padStart(6)}  ${name}`);
    console.log('scopes inside them:');
    for (const [name, ms] of scopes.slice(0, top)) console.log(`  ${ms.toFixed(2).padStart(6)}  ${name}`);
    if (errors.length) console.log(JSON.stringify({ errors: [...new Set(errors)].slice(0, 5) }));
} finally {
    await browser.close();
    server.close();
}
