import { chromium } from 'playwright';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { HOST_PAGE } from '../../../tools/launchers/minigameHost.mjs';
import { mimeOf, serveDir } from '../../../tools/lib/staticServer.mjs';

// A mini-game package starts and draws, in a headless browser behind the engine's stand-in for the host (a CommonJS loader
// and the `wx` global). It stands in for WeChat and is not WeChat: what it shows is that the package's own entry, its
// subpackages and its bundle find each other. MINIGAME_DIR is the export (default output/space-frigate/wechat);
// MINIGAME_ENTRIES=0 has the host load a subpackage without running its entry.
const dir = path.resolve(process.env.MINIGAME_DIR ?? 'output/space-frigate/wechat');
const out = path.resolve('output/space-frigate/frames');
const angle = process.platform === 'win32' ? 'd3d11' : process.platform === 'darwin' ? 'metal' : 'swiftshader';
const game = JSON.parse(await readFile(path.join(dir, 'game.json'), 'utf8'));
const subpackages = process.env.MINIGAME_ENTRIES === '0' ? [] : (game.subPackages ?? []);
await mkdir(out, { recursive: true });
const page0 = HOST_PAGE('game.js', null, { hostGlobal: 'wx', subpackages });
const server = await serveDir(dir, {
    route: (rel) => (rel === '' || rel === 'index.html' ? { body: page0 } : null),
    shape: ({ abs }) => (abs.endsWith('.br') ? { headers: { 'content-type': mimeOf(abs.slice(0, -3)), 'content-encoding': 'br' } } : null),
});
const browser = await chromium.launch({ headless: true, args: [`--use-angle=${angle}`, '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const said = [], errors = [];
page.on('console', (m) => {
    const text = m.text().slice(0, 300);
    if (m.type() === 'error' || /\[minigame\] boot failed|\[estella\]|uncaught|is not a function|no such file/i.test(text)) errors.push(text);
    if (/^\[(minigame|engine|estella|model-bake)\]|rendering through |subpackage|WARN|ERROR/.test(text)) said.push(text);
});
page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
const requested = [];
page.on('request', (r) => { const u = new URL(r.url()).pathname; if (/game-bundle|subpackages\//.test(u)) requested.push(u); });
await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load', timeout: 120000 });
const waitMs = Number(process.env.MINIGAME_WAIT ?? 90000);
const drew = await page.evaluate((limit) => new Promise((resolve) => {
    const deadline = Date.now() + limit;
    let frames = 0;
    const tick = () => {
        const c = document.querySelector('canvas');
        if (c && c.width > 0 && c.height > 0 && globalThis.__estellaIdentDone === true) frames++;
        if (frames >= 120) return resolve(true);
        if (Date.now() > deadline) return resolve(false);
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}), waitMs).catch((e) => { errors.push(String(e)); return false; });
// Past the first frames: whether the game gets through its own loading to the helm.
const ready = drew && await page.waitForFunction(() => globalThis.__spaceHud?.ready === true, null, { timeout: Number(process.env.MINIGAME_READY ?? 120000), polling: 500 }).then(() => true, () => false);
const shot = path.join(out, `minigame-${subpackages.length ? 'entries' : 'require'}.png`);
await page.screenshot({ path: shot, timeout: 60000 }).catch(() => undefined);
// Whether the 3D world came up from its subpackage (a rock's pieces are bodies in it): given a moment, since it is asked for as the scene is.
if (ready) await page.waitForFunction(() => globalThis.__spaceHud?.wrecks?.solid === true, null, { timeout: 15000, polling: 500 }).catch(() => undefined);
const wrecks = await page.evaluate(() => ({ ...(globalThis.__spaceHud?.wrecks ?? {}) })).catch(() => null);
const hud = await page.evaluate(() => ({ hud: globalThis.__spaceHud ?? null, load: globalThis.__spaceLoad ?? null, handed: typeof globalThis.__estellaGameBundle })).catch(() => null);
console.log(JSON.stringify({ dir, entriesRun: subpackages.length > 0, drew, ready, wrecks, shot, hud, requested: [...new Set(requested)], said: said.slice(0, 30), errors: errors.slice(0, 12) }, null, 1));
await browser.close();
server.close();
process.exit(drew && errors.length === 0 ? 0 : 1);
