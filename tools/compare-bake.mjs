import { chromium } from 'playwright';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { serveHost } from '../../../tools/lib/staticServer.mjs';

// The same close views of the frigate with her maps made at several sizes, at a phone's screen, to see what a smaller
// map costs the picture. BAKE_SIZES is the list (`?bake=`), BAKE_SCREEN the window as WxH@ratio.
const root = path.resolve('output/space-frigate');
const out = path.join(root, 'compare');
const angle = process.platform === 'win32' ? 'd3d11' : process.platform === 'darwin' ? 'metal' : 'swiftshader';
const sizes = (process.env.BAKE_SIZES ?? '4096,1024,512').split(',').map(Number);
const [wh, ratio] = (process.env.BAKE_SCREEN ?? '844x390@3').split('@');
const [width, height] = wh.split('x').map(Number);
const VIEWS = [
    { name: 'whole', view: { yaw: 0.7, pitch: 0.25, distance: 150, height: 0, along: 0 } },
    { name: 'close', view: { yaw: 1.1, pitch: 0.2, distance: 55, height: 0, along: 0 } },
    { name: 'bow', view: { yaw: 2.4, pitch: 0.3, distance: 38, height: 0, along: 30 } },
];
await mkdir(out, { recursive: true });
const server = await serveHost(path.join(root, process.env.SPACE_WEB ?? 'web'));
for (const size of sizes) {
    const context = await chromium.launchPersistentContext(await mkdtemp(path.join(tmpdir(), 'space-compare-')), { headless: true, viewport: { width, height }, deviceScaleFactor: Number(ratio ?? 1), args: [`--use-angle=${angle}`, '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/?seed=1&headless&bake=${size}`, { waitUntil: 'load', timeout: 300000 });
    await page.waitForFunction(() => (globalThis.__spaceLoad?.settledAt ?? 0) > 0, null, { timeout: 900000, polling: 250 });
    await page.waitForTimeout(4000);
    await page.evaluate(() => window.__estellaCooked.setPaused(true));
    for (const { name, view } of VIEWS) {
        await page.evaluate((to) => window.__spaceView(to), view);
        for (let i = 0; i < 4; i++) { await page.evaluate(() => window.__estellaCooked.step(60)); await page.waitForTimeout(60); }
        const file = path.join(out, `${name}-${size}.png`);
        await page.screenshot({ path: file, timeout: 60000 });
        console.log(file);
    }
    await context.close();
}
server.close();
