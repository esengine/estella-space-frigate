// What the anchorage costs a frame, and what each thing in it adds: the surf's view held still, the game left to run by itself,
// once for each set of settings in CASES (laid over the sea's own through ANCHORAGE_LOOK's fields). For each: the time between
// frames and what the engine says the frame cost the GPU.
//   node examples/space-frigate/tools/measure-anchorage.mjs        (from the engine's folder; ANCHORAGE_WEB names the export)
import { chromium } from 'playwright';
import path from 'node:path';
import { serveHost } from '../../../tools/lib/staticServer.mjs';

const root = path.resolve('output/space-frigate');
const angle = process.platform === 'win32' ? 'd3d11' : process.platform === 'darwin' ? 'metal' : 'swiftshader';
const [W, H] = (process.env.FRAME_SIZE ?? '1920x1080').split('x').map(Number);
const COARSE = { cellSize: 2, rings: 7 };
const CASES = Object.entries({
    'as shipped': {},
    'no spray': { zone: { spray: 0 } },
    'no spray, no lip': { zone: { spray: 0 }, water: { u_breakerCurl: 0 } },
    'no spray, coarse sea (2 m cells)': { zone: { spray: 0, ...COARSE } },
    'no spray, coarse sea, no growth': { zone: { spray: 0, ...COARSE }, off: ['growth'] },
}).filter(([name]) => !process.env.ANCHORAGE_CASE || name === process.env.ANCHORAGE_CASE);
const server = await serveHost(path.join(root, process.env.ANCHORAGE_WEB ?? 'web'));
const browser = await chromium.launch({ headless: true, args: [`--use-angle=${angle}`, '--enable-webgl', '--ignore-gpu-blocklist', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-gpu-vsync', '--disable-frame-rate-limit'] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];
try {
    for (const [name, look] of CASES) {
        const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
        await page.addInitScript(() => { try { localStorage.setItem('space-frigate:graphics', JSON.stringify({ mode: 'high', off: [] })); } catch { /* no storage */ } });
        await page.goto(`http://127.0.0.1:${server.address().port}/?seed=1&meter=1`, { waitUntil: 'load', timeout: 300000 });
        await page.waitForFunction(() => window.__spaceHud?.ready, null, { timeout: 600000, polling: 1000 });
        await wait(4000);
        const voyage = await sample(page, 6);
        await page.evaluate((over) => {
            const hud = window.__spaceHud;
            Object.assign(hud.seaLook, over, { weather: 'clear', hold: 100000 });
            // Every view is the surf's, so the camera stays on it however long the measuring takes.
            const shore = { ...hud.seaShots[1] };
            for (const shot of hud.seaShots) Object.assign(shot, shore);
            hud.showroom.asked = 'anchorage';
        }, look);
        await page.waitForFunction(() => window.__spaceHud.showroom.on && window.__spaceHud.showroom.veil === 0, null, { timeout: 300000, polling: 500 });
        await wait(12000);
        const there = await sample(page, 10);
        report.push({ case: name, voyage, anchorage: there });
        console.log(JSON.stringify(report[report.length - 1]));
        await page.close();
    }
} finally {
    await browser.close();
    server.close();
}

async function sample(page, seconds) {
    await page.evaluate(() => {
        window.__gaps = []; window.__gpu = [];
        let last = performance.now();
        const tick = (now) => { window.__gaps.push(now - last); last = now; const m = globalThis.__spaceMeter; if (m && m.gpuMs > 0) window.__gpu.push(m.gpuMs); window.__raf = requestAnimationFrame(tick); };
        window.__raf = requestAnimationFrame(tick);
    });
    await wait(seconds * 1000);
    return page.evaluate(() => {
        cancelAnimationFrame(window.__raf);
        const gaps = window.__gaps.slice(2).sort((a, b) => a - b), n = gaps.length || 1, gpu = window.__gpu;
        const mean = gaps.reduce((s, v) => s + v, 0) / n;
        return { fps: +(1000 / mean).toFixed(1), frameMs: +mean.toFixed(1), p95: +(gaps[Math.floor(n * 0.95)] ?? 0).toFixed(1), gpuMs: gpu.length ? +(gpu.reduce((s, v) => s + v, 0) / gpu.length).toFixed(2) : null, draws: globalThis.__spaceMeter?.draws ?? null };
    });
}
