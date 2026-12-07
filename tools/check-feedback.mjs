// What the glass does as things happen: tonnage rising off a broken rock, a raider's end called, the edges lit when she
// is struck and beating while her hull is low, a rule drawn under a contract complete. Each is brought about in the web
// export, at the level a desktop is given and at the low level (where these are on a canvas of their own), read back from
// the HUD's own account and photographed to output/space-frigate/feedback.
//   node examples/space-frigate/tools/check-feedback.mjs
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { serveHost } from '../../../tools/lib/staticServer.mjs';

const root = path.resolve('output/space-frigate'), out = path.join(root, 'feedback');
const angle = process.platform === 'win32' ? 'd3d11' : process.platform === 'darwin' ? 'metal' : 'swiftshader';
await mkdir(out, { recursive: true });
const server = await serveHost(path.join(root, 'web'));
const browser = await chromium.launch({ headless: true, args: [`--use-angle=${angle}`, '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const problems = [], findings = [];
const expect = (what, ok, detail) => { findings.push({ what, ok, detail }); if (!ok) problems.push(`${what}: ${JSON.stringify(detail)}`); };

try {
    for (const level of ['auto', 'low']) {
        const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
        page.on('pageerror', (e) => problems.push(String(e)));
        page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text().slice(0, 300)); });
        if (level !== 'auto') await page.addInitScript((mode) => { try { localStorage.setItem('space-frigate:graphics', JSON.stringify({ mode, off: [] })); } catch { /* no storage */ } }, level);
        await page.goto(`http://127.0.0.1:${server.address().port}/?headless&seed=7`, { waitUntil: 'load', timeout: 120000 });
        await page.waitForFunction(() => window.__estellaCooked?.facts().ready, null, { timeout: 600000 });
        await page.waitForFunction(() => window.__spaceHud?.ready || window.__spaceHud?.error, null, { timeout: 120000 });
        await page.waitForLoadState('networkidle', { timeout: 120000 }).catch(() => {});
        await page.evaluate(() => window.__estellaCooked.setPaused(true));
        const step = (n) => page.evaluate((frames) => window.__estellaCooked.step(frames), n);
        const seen = () => page.evaluate(() => ({ ...window.__spaceHud.feedback }));
        const shoot = async (name) => { await page.screenshot({ path: path.join(out, `${level}-${name}.png`), timeout: 60000 }); };
        await step(240);
        await page.keyboard.down('Digit2'); await step(1); await page.keyboard.up('Digit2');
        await page.evaluate(() => { window.__spaceHud.foes.peace = true; });
        await step(120);
        const quiet = await seen();
        expect(`${level}: with nothing happening the glass shows none of it`, quiet.calls === 0 && quiet.edge === 0 && quiet.rule === 0, quiet);

        await page.evaluate(() => { const m = window.__spaceHud.mining; m.hold += 3.2; m.broken++; });
        await step(12);
        const ore = await seen();
        expect(`${level}: a rock broken calls the tonnage it gave`, ore.calls === 1 && ore.last === '+3.2 T', ore);
        await shoot('1-ore');

        await page.evaluate(() => { const h = window.__spaceHud; h.foes.list[0].alive = true; h.foes.list[0].hull = 1; });
        await step(2);
        await page.evaluate(() => { const h = window.__spaceHud; h.guns.hurt(0, { ...h.foes.list[0].mind.at }); });
        await step(12);
        const kill = await seen();
        expect(`${level}: a raider shot down is called`, kill.calls === 2 && /^RAIDER DOWN/.test(kill.last), kill);
        await shoot('2-raider');

        await page.evaluate(() => { window.__spaceHud.ship.shield -= 0.1; });
        await step(2);
        const glanced = await seen();
        await shoot('3-shield');
        expect(`${level}: struck on the shield, the edges take the shield's colour`, glanced.tone === 'shield' && glanced.edge > 0.2, glanced);
        await step(90);
        const faded = await seen();
        expect(`${level}: and are dark again within a second and a half`, faded.edge === 0, faded);

        await page.evaluate(() => { const s = window.__spaceHud.ship; s.shield = 0; s.struck = s.time; s.hull = 0.9; });
        await step(2);
        const holed = await seen();
        await shoot('4-hull');
        expect(`${level}: struck through to the hull, the alarm's`, holed.tone === 'hull' && holed.edge > 0.5, holed);
        await step(120);
        const sound = await seen();
        expect(`${level}: and with the hull still sound they go dark`, sound.edge === 0, sound);

        await page.evaluate(() => { const s = window.__spaceHud.ship; s.struck = s.time; s.hull = 0.2; });
        await step(180);
        const low = await seen();
        await shoot('5-low-hull');
        expect(`${level}: with the hull low they keep beating`, low.tone === 'hull' && low.edge >= 0.28, low);
        await page.evaluate(() => { window.__spaceHud.ship.hull = 1; window.__spaceHud.ship.shield = 1; });
        await step(60);

        await page.evaluate(() => { window.__spaceHud.contract.completions++; });
        await step(30);
        const ruled = await seen();
        await shoot('6-rule');
        expect(`${level}: a contract complete draws its rule`, ruled.rule > 400, ruled);
        await page.evaluate(() => { window.__spaceHud.contract.completions--; });
        await step(150);
        const over = await seen();
        expect(`${level}: and all of it is gone again`, over.rule === 0 && over.edge === 0, over);
        await page.close();
    }
} catch (err) {
    problems.push(String(err?.stack ?? err));
} finally {
    await browser.close();
    server.close();
}
console.log(JSON.stringify({ findings, problems: [...new Set(problems)] }, null, 1));
if (problems.length > 0) process.exitCode = 1;
