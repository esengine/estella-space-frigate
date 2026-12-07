// What each system costs a frame at a phone's CPU speed: the web export under way at the level a phone is given, the
// page's CPU slowed, the game stepped a frame at a time and the engine asked what that frame's systems and scopes cost.
// The same frames are stepped every run (the voyage is seeded), so two runs can be laid side by side.
//   node examples/space-frigate/tools/measure-systems.mjs
// SYSTEMS_DIR is the export, SYSTEMS_FRAMES how many frames, SYSTEMS_RATE the slowdown, SYSTEMS_TOP how many rows;
// SYSTEMS_TOUR=1 leaves the opening tour's camera on, SYSTEMS_PLAIN=1 stops after the frames timed with nothing on.
import { chromium } from 'playwright';
import { writeFile } from 'node:fs/promises';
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
    // SYSTEMS_GL counts the WebGL calls a frame makes, by name. Counting is itself a cost: read the times of a run without it.
    if (process.env.SYSTEMS_GL) await page.addInitScript(() => {
        const calls = (globalThis.__glCalls = {}), proto = WebGL2RenderingContext.prototype;
        for (const name of Object.getOwnPropertyNames(proto)) {
            const real = Object.getOwnPropertyDescriptor(proto, name)?.value;
            if (typeof real !== 'function') continue;
            proto[name] = function (...args) { calls[name] = (calls[name] ?? 0) + 1; return real.apply(this, args); };
        }
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/?headless&seed=7`, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => window.__estellaCooked?.facts().ready, null, { timeout: 600000 });
    await page.waitForFunction(() => window.__spaceHud?.ready || window.__spaceHud?.error, null, { timeout: 120000 });
    await page.waitForLoadState('networkidle', { timeout: 120000 }).catch(() => {});
    await page.evaluate(() => window.__estellaCooked.setPaused(true));
    const step = (n) => page.evaluate((count) => window.__estellaCooked.step(count), n);
    await step(120);
    for (let i = 0; i < 3; i++) { await page.keyboard.down('KeyW'); await step(1); await page.keyboard.up('KeyW'); await step(1); }
    // A view of her own ends the tour, whose camera never stands still: under the helm it does, and raiders come.
    if (process.env.SYSTEMS_TOUR !== '1') { await page.keyboard.down('Digit2'); await step(1); await page.keyboard.up('Digit2'); await step(1); await page.evaluate(() => { window.__spaceHud.foes.peace = true; }); }
    await step(600);
    await slowCpu(page, rate);
    // First as a player has them: nothing asked of the engine, so no profiler and no per-pass GPU timers are on.
    const plain = await page.evaluate(async (count) => {
        const hook = window.__estellaCooked, took = [];
        for (let i = 0; i < count; i++) { const from = performance.now(); await hook.step(1); took.push(performance.now() - from); }
        took.sort((x, y) => x - y);
        return { mean: took.reduce((sum, ms) => sum + ms, 0) / count, median: took[count >> 1], least: took[0] };
    }, frames);
    console.log(`CPU slowed x${rate}, low level, ${frames} frames under way, nothing measured inside: a stepped frame ${plain.mean.toFixed(2)} ms (median ${plain.median.toFixed(2)}, least ${plain.least.toFixed(2)})`);
    if (process.env.SYSTEMS_PLAIN) { await browser.close(); server.close(); process.exit(0); }
    await page.evaluate(() => window.__estellaCooked.costs());
    await step(30);
    // SYSTEMS_PROFILE keeps where the main thread was while the frames were stepped, and says which functions it was in.
    const cdp = process.env.SYSTEMS_PROFILE ? await page.context().newCDPSession(page) : null;
    if (cdp) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); }
    await page.evaluate(() => { for (const name in globalThis.__glCalls ?? {}) delete globalThis.__glCalls[name]; });
    const sums = await page.evaluate(async (count) => {
        const hook = window.__estellaCooked, systems = {}, scopes = {}, native = {}, kept = {};
        let total = 0;
        for (let i = 0; i < count; i++) {
            const from = performance.now();
            await hook.step(1);
            total += performance.now() - from;
            const costs = hook.costs();
            for (const s of costs.systems) systems[s.name] = (systems[s.name] ?? 0) + s.ms;
            for (const s of costs.scopes) scopes[`${s.system} > ${s.name}`] = (scopes[`${s.system} > ${s.name}`] ?? 0) + s.ms;
            for (const name in costs.native) native[name] = (native[name] ?? 0) + costs.native[name];
            const counted = hook.render();
            for (const name in counted) if (/shadow\.(reused|draws)$|castChanged|overlay\.(kept|rebuilt|inputs)$/.test(name)) kept[name] = (kept[name] ?? 0) + counted[name];
        }
        return { systems, scopes, native, total, drawn: hook.drawn(), counters: hook.render(), kept, gl: globalThis.__glCalls ?? null };
    }, frames);
    if (cdp) {
        const { profile } = await cdp.send('Profiler.stop');
        await writeFile(process.env.SYSTEMS_PROFILE, JSON.stringify(profile));
        const byId = new Map(profile.nodes.map((node) => [node.id, node])), self = new Map();
        let wasm = 0, script = 0;
        profile.samples.forEach((id, i) => {
            const frame = byId.get(id).callFrame, ms = (profile.timeDeltas[i] ?? 0) / 1000;
            if (frame.functionName === '(idle)' || frame.functionName === '(program)') return;
            if (/^wasm-function|\.wasm/.test(frame.functionName) || /wasm/.test(frame.url)) { wasm += ms; return; }
            script += ms;
            const key = `${frame.functionName || '(anonymous)'} ${frame.url.split('/').pop()}:${frame.lineNumber}`;
            self.set(key, (self.get(key) ?? 0) + ms);
        });
        console.log(`profile: wasm ${(wasm / frames).toFixed(2)} ms a frame, scripts ${(script / frames).toFixed(2)}; scripts by their own time:`);
        for (const [name, ms] of [...self.entries()].sort((x, y) => y[1] - x[1]).slice(0, Number(process.env.SYSTEMS_HOT ?? 40))) console.log(`  ${(ms / frames).toFixed(3).padStart(7)}  ${name}`);
    }
    const rows = (of) => Object.entries(of).map(([name, ms]) => [name, ms / frames]).sort((a, b) => b[1] - a[1]);
    const systems = rows(sums.systems), scopes = rows(sums.scopes);
    console.log(`with the engine's scopes on: a stepped frame ${(sums.total / frames).toFixed(2)} ms, its systems ${systems.reduce((s, r) => s + r[1], 0).toFixed(2)} ms`);
    console.log('systems, ms a frame:');
    for (const [name, ms] of systems.slice(0, top)) console.log(`  ${ms.toFixed(2).padStart(6)}  ${name}`);
    console.log('scopes inside them:');
    for (const [name, ms] of scopes.slice(0, top)) console.log(`  ${ms.toFixed(2).padStart(6)}  ${name}`);
    console.log('inside the engine (these nest, so they do not add up):');
    for (const [name, ms] of rows(sums.native).slice(0, Number(process.env.SYSTEMS_NATIVE ?? 40))) console.log(`  ${ms.toFixed(3).padStart(7)}  ${name}`);
    console.log(`drawn: ${JSON.stringify(sums.drawn)}`);
    console.log(`what was kept from the frame before, a frame: ${JSON.stringify(Object.fromEntries(Object.entries(sums.kept).map(([name, n]) => [name, +(n / frames).toFixed(2)])))}`);
    console.log(`the last frame's counters: ${JSON.stringify(Object.fromEntries(Object.entries(sums.counters).filter(([name]) => new RegExp(process.env.SYSTEMS_COUNTERS ?? 'overlay|shadow|passes|glCalls|draws').test(name))))}`);
    if (sums.gl) {
        const gl = Object.entries(sums.gl).map(([name, n]) => [name, n / frames]).sort((x, y) => y[1] - x[1]);
        console.log(`WebGL calls a frame: ${gl.reduce((n, r) => n + r[1], 0).toFixed(0)}`);
        for (const [name, n] of gl.slice(0, 30)) console.log(`  ${n.toFixed(1).padStart(7)}  ${name}`);
    }
    if (errors.length) console.log(JSON.stringify({ errors: [...new Set(errors)].slice(0, 5) }));
} finally {
    await browser.close();
    server.close();
}
