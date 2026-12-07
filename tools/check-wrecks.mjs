// A rock breaks into its pieces: the web export, a rock locked and looked at, then shot through, and what the game says
// became of it (how many pieces are afloat, how many were thrown as bodies, whether they spread and were taken away),
// photographed as it goes to output/space-frigate/wrecks.
//   node examples/space-frigate/tools/check-wrecks.mjs
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { serveHost } from '../../../tools/lib/staticServer.mjs';

const root = path.resolve('output/space-frigate'), out = path.join(root, 'wrecks');
const angle = process.platform === 'win32' ? 'd3d11' : process.platform === 'darwin' ? 'metal' : 'swiftshader';
await mkdir(out, { recursive: true });
const server = await serveHost(path.join(root, 'web'));
const browser = await chromium.launch({ headless: true, args: [`--use-angle=${angle}`, '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const problems = [], findings = [];
const expect = (what, ok, detail) => { findings.push({ what, ok, detail }); if (!ok) problems.push(`${what}: ${JSON.stringify(detail)}`); };
try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => problems.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' || /breakable|physics/i.test(m.text())) problems.push(m.text().slice(0, 300)); });
    await page.goto(`http://127.0.0.1:${server.address().port}/?headless&seed=7`, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => window.__estellaCooked?.facts().ready, null, { timeout: 600000 });
    await page.waitForFunction(() => window.__spaceHud?.ready || window.__spaceHud?.error, null, { timeout: 120000 });
    await page.waitForLoadState('networkidle', { timeout: 120000 }).catch(() => {});
    await page.evaluate(() => window.__estellaCooked.setPaused(true));
    const step = (n) => page.evaluate((frames) => window.__estellaCooked.step(frames), n);
    const tap = async (key) => { await page.keyboard.down(key); await step(1); await page.keyboard.up(key); await step(1); };
    const seen = () => page.evaluate(() => ({ ...window.__spaceHud.wrecks, selected: window.__spaceHud.selected, broken: window.__spaceHud.mining.broken }));
    await step(240);
    await tap('Digit2');
    await page.evaluate(() => { window.__spaceHud.foes.peace = true; });
    await tap('KeyT');
    await step(90);
    await tap('KeyL');
    await step(120);
    // The pieces are files of their own, fetched while the rock is whole: given the time a fetch takes.
    await page.waitForTimeout(3000);
    await step(30);
    const before = await seen();
    expect('the 3D world is up, her hull is seven boxes in it, and a rock is locked', before.ready && before.solid && before.hull === 7 && before.selected >= 0 && before.afloat === 0, before);
    await page.screenshot({ path: path.join(out, '0-whole.png') });
    // A rock is brought close above her deck, where a view of her shows it and its pieces have her hull to meet.
    await page.evaluate(() => { const hook = window.__estellaCooked; hook.setPose('Rock4', [-34, 30, 10], [0, 0, 0, 1]); hook.setScale('Rock4', 16); });
    await step(1);
    await page.evaluate(() => { const hook = window.__estellaCooked; hook.setPose('Rock4', [-34, 30, 10], [0, 0, 0, 1]); });
    await page.screenshot({ path: path.join(out, '0-close.png') });
    await page.evaluate(() => { window.__spaceHud.guns.strike(4, 999); });
    for (let i = 0; i < 40 && (await seen()).afloat === 0; i++) { await page.waitForTimeout(100); await step(2); }
    await step(6);
    const struck = await seen();
    expect('shot through, it is in its pieces, each thrown as a body', struck.broken === before.broken + 1 && struck.afloat >= 8 && struck.thrown === struck.afloat, struck);
    await page.screenshot({ path: path.join(out, '1-struck.png') });
    await step(45);
    await page.screenshot({ path: path.join(out, '2-apart.png') });
    await step(120);
    await page.screenshot({ path: path.join(out, '3-adrift.png') });
    await step(60 * 9);
    const gone = await seen();
    expect('and its pieces are taken away when they have had their time', gone.afloat === 0, gone);
} catch (err) {
    problems.push(String(err?.stack ?? err));
} finally {
    await browser.close();
    server.close();
}
console.log(JSON.stringify({ findings, problems: [...new Set(problems)] }, null, 1));
if (problems.length > 0) process.exitCode = 1;
