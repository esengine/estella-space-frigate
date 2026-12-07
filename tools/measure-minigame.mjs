import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HOST_PAGE } from '../../../tools/launchers/minigameHost.mjs';
import { cpuSlowdown, slowCpu, slowdownLabel } from '../../../tools/lib/phoneCpu.mjs';
import { mimeOf, serveDir } from '../../../tools/lib/staticServer.mjs';

// What a mini-game package costs at a phone's CPU speed: the package behind the engine's stand-in for the host, at a
// phone's screen, at the graphics level a phone's GPU is given, with the page's CPU slowed (five times unless
// ESTELLA_CPU_SLOWDOWN says otherwise). It keeps how long loading took, the time between frames, how much of a frame the
// main thread was busy and whether in scripts or in the engine's wasm, the draws, and the memory. The GPU is this
// machine's: its times are not a phone's, and are kept only to be compared with one another.
// MINIGAME_DIR is the export; MINIGAME_SCREENS a list of WxH@ratio; MINIGAME_LEVEL low | medium | high | auto.
const dir = path.resolve(process.env.MINIGAME_DIR ?? 'output/space-frigate/wechat');
const out = path.resolve('output/space-frigate/frames');
// MINIGAME_ANGLE picks the browser's graphics backend: `swiftshader` draws on the CPU and takes ASTC, the format a phone is given.
const angle = process.env.MINIGAME_ANGLE ?? (process.platform === 'win32' ? 'd3d11' : process.platform === 'darwin' ? 'metal' : 'swiftshader');
const rate = cpuSlowdown();
const level = process.env.MINIGAME_LEVEL ?? 'low';
const SCREENS = (process.env.MINIGAME_SCREENS ?? '800x360@2,844x390@3').split(',').map((s) => { const [wh, r] = s.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, ratio: Number(r ?? 1) }; });
const game = JSON.parse(await readFile(path.join(dir, 'game.json'), 'utf8'));
await mkdir(out, { recursive: true });
const hostPage = HOST_PAGE('game.js', null, { hostGlobal: 'wx', subpackages: game.subPackages ?? [] });
const server = await serveDir(dir, {
    route: (rel) => (rel === '' || rel === 'index.html' ? { body: hostPage } : null),
    shape: ({ abs }) => (abs.endsWith('.br') ? { headers: { 'content-type': mimeOf(abs.slice(0, -3)), 'content-encoding': 'br' } } : null),
});
const browser = await chromium.launch({ headless: true, args: [`--use-angle=${angle}`, '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling', '--enable-precise-memory-info'] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];
console.log(`${slowdownLabel(rate)}; graphics ${level}`);

for (const screen of SCREENS) {
    const tag = `${screen.w}x${screen.h}@${screen.ratio}`;
    const page = await browser.newPage({ viewport: { width: screen.w, height: screen.h }, deviceScaleFactor: screen.ratio });
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
    if (level !== 'auto') await page.addInitScript((mode) => { try { localStorage.setItem('space-frigate:graphics', JSON.stringify({ mode, off: [] })); } catch { /* no storage */ } }, level);
    await slowCpu(page, rate);
    // MINIGAME_LOAD_PROFILE keeps where the main thread was from opening the page to the helm.
    const loading = process.env.MINIGAME_LOAD_PROFILE ? await page.context().newCDPSession(page) : null;
    if (loading) { await loading.send('Profiler.enable'); await loading.send('Profiler.setSamplingInterval', { interval: 1000 }); await loading.send('Profiler.start'); }
    const began = Date.now();
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load', timeout: 300000 });
    const ready = await page.waitForFunction(() => globalThis.__spaceHud?.ready === true, null, { timeout: 600000, polling: 500 }).then(() => true, () => false);
    const loadedMs = Date.now() - began;
    if (loading) { const { profile } = await loading.send('Profiler.stop'); await writeFile(path.join(out, 'minigame-profile-loading.json'), JSON.stringify({ profile })); }
    if (!ready) { console.log(JSON.stringify({ screen: tag, ready, errors: errors.slice(0, 6) })); await page.close(); continue; }
    // What is made after the helm is up (sounds and music from their recipes) is made on this thread behind the stand-in
    // host, which has no workers, where WeChat gives it one: the frames are timed once nothing is being made.
    const makingFrom = Date.now();
    for (let quiet = 0; quiet < 4 && Date.now() - makingFrom < Number(process.env.MINIGAME_MAKING ?? 300000);) {
        quiet = (await page.evaluate(() => globalThis.__spaceMeter?.building ?? '')) === '' ? quiet + 1 : 0;
        await wait(500);
    }
    const madeMs = Date.now() - makingFrom - 2000;
    await wait(Number(process.env.MINIGAME_SETTLE ?? 6000));
    await page.evaluate(() => {
        window.__gaps = [];
        let last = performance.now();
        const tick = (now) => { window.__gaps.push(now - last); last = now; requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
    });
    const cdp = await page.context().newCDPSession(page);
    const take = async (what, seconds, during) => {
        await page.evaluate(() => { window.__gaps.length = 0; window.__gpu = []; window.__meter = setInterval(() => { const f = globalThis.__spaceMeter; if (f) window.__gpu.push([f.gpuMs, f.draws, f.bytes]); }, 100); });
        // MINIGAME_WALL times the frames with no profiler on: starting one is itself a pause of some tenths of a second.
        const wall = !!process.env.MINIGAME_WALL;
        if (!wall) {
            await cdp.send('Profiler.enable');
            await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
            await cdp.send('Profiler.start');
        }
        const from = Date.now();
        await during?.(seconds);
        const left = seconds * 1000 - (Date.now() - from);
        if (left > 0) await wait(left);
        const { profile } = wall ? { profile: { nodes: [], samples: [], timeDeltas: [] } } : await cdp.send('Profiler.stop');
        if (process.env.MINIGAME_PROFILE) await writeFile(path.join(out, `minigame-profile-${what.replace(/\W+/g, '-')}.json`), JSON.stringify({ frames: 0, profile }));
        const got = await page.evaluate(() => { clearInterval(window.__meter); const c = document.querySelector('canvas'); return { gaps: window.__gaps.slice(2), gpu: window.__gpu, graphics: { ...(globalThis.__spaceGraphics ?? {}) }, canvas: c ? [c.width, c.height] : null, heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null }; });
        const gaps = [...got.gaps].sort((a, b) => a - b), n = gaps.length || 1;
        const mean = gaps.reduce((s, v) => s + v, 0) / n;
        // Where the main thread was: idle, in the engine's wasm, or in scripts (the SDK, the game, the browser's own work).
        const byId = new Map(profile.nodes.map((node) => [node.id, node]));
        const deltas = profile.timeDeltas ?? [];
        let idle = 0, wasm = 0, script = 0;
        const self = new Map();
        profile.samples.forEach((id, i) => {
            const frame = byId.get(id).callFrame, ms = (deltas[i] ?? 0) / 1000;
            if (frame.functionName === '(idle)') idle += ms;
            else if (/^wasm-function|\.wasm/.test(frame.functionName) || /wasm/.test(frame.url)) wasm += ms;
            else script += ms;
            if (frame.functionName !== '(idle)') { const key = `${frame.functionName || '(anonymous)'} ${frame.url.split('/').pop()}:${frame.lineNumber}`; self.set(key, (self.get(key) ?? 0) + ms); }
        });
        const busy = wasm + script;
        const gpu = got.gpu.filter((g) => g[0] > 0);
        const line = {
            screen: tag, what, canvas: got.canvas, graphics: { level: got.graphics.level, scale: got.graphics.scale, msaa: got.graphics.msaa, aa: got.graphics.antialiasing, ssao: got.graphics.ssao },
            fps: +(1000 / mean).toFixed(1), longest: got.gaps.map((g, i) => [g, i]).sort((x, y) => y[0] - x[0]).slice(0, 3).map(([g, i]) => `${Math.round(g)} ms at frame ${i}`), frameMs: { mean: +mean.toFixed(1), p95: +gaps[Math.floor(n * 0.95)].toFixed(1), worst: +gaps[n - 1].toFixed(1) }, over33ms: gaps.filter((g) => g > 33.4).length, frames: n,
            busyMsPerFrame: +(busy / n).toFixed(2), wasmMsPerFrame: +(wasm / n).toFixed(2), scriptMsPerFrame: +(script / n).toFixed(2),
            gpuMs: gpu.length ? +(gpu.reduce((s, g) => s + g[0], 0) / gpu.length).toFixed(2) : null, draws: gpu.length ? Math.round(gpu.reduce((s, g) => s + g[1], 0) / gpu.length) : null,
            gpuMB: gpu.length ? Math.round(gpu[gpu.length - 1][2] / 1048576) : null, jsHeapMB: got.heapMB,
            hot: [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.MINIGAME_HOT ?? 8)).map(([name, ms]) => `${(ms / n).toFixed(2)} ms ${name}`),
        };
        report.push(line);
        console.log(JSON.stringify({ ...line, hot: undefined }));
        return line;
    };
    const drag = async (seconds) => {
        await page.mouse.move(screen.w * 0.5, screen.h * 0.45);
        await page.mouse.down();
        for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
            const t = Date.now() / 1000;
            await page.mouse.move(screen.w * (0.5 + 0.22 * Math.sin(t * 1.7)), screen.h * (0.45 + 0.12 * Math.sin(t * 1.1)));
            await wait(16);
        }
        await page.mouse.up();
    };
    const formats = await page.evaluate(() => { const gl = document.createElement('canvas').getContext('webgl2'); return (gl?.getSupportedExtensions() ?? []).filter((e) => /compressed_texture/.test(e)).map((e) => e.replace(/^.*compressed_texture_/, '')); });
    console.log(JSON.stringify({ screen: tag, loadedToHelmMs: loadedMs, takes: formats, makingAfterHelmMs: Math.max(0, madeMs), load: await page.evaluate(() => globalThis.__spaceLoad ?? null) }));
    const still = await take('lying still', 8);
    await take('camera dragged', 8, drag);
    await page.keyboard.press('KeyW'); await page.keyboard.press('KeyW'); await page.keyboard.press('KeyW'); await page.keyboard.press('KeyW');
    await wait(4000);
    await take('under way', 8);
    // A view of her own ends the opening tour, whose camera never stands still: what is kept from one frame to the next
    // (her shadows) is kept only under a camera that does.
    await page.keyboard.press('Digit2');
    await wait(3000);
    await take('at the helm', 8);
    console.log('  hot, lying still:');
    for (const hot of still.hot) console.log(`    ${hot}`);
    await page.screenshot({ path: path.join(out, `minigame-${tag.replace('@', '-x')}-${level}.png`) }).catch(() => undefined);
    if (errors.length) console.log(JSON.stringify({ screen: tag, errors: [...new Set(errors)].slice(0, 5) }));
    await page.close();
}
await browser.close();
server.close();
await writeFile(path.join(out, `minigame-${level}-x${rate}.json`), JSON.stringify(report, null, 1));
