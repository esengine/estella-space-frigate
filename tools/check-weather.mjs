// The weather of a world she is down on: she is taken to the first world of a kind (an ocean world unless told another),
// brought low over its shore, and each weather the engine has is held in turn and photographed, to
// output/space-frigate/weather-<kind>.   node examples/space-frigate/tools/check-weather.mjs [kind=4] [seed=1]
// WEATHER_ONLY=rain,storm holds only those; WEATHER_LEVEL low | medium | high asks for a graphics level.
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { serveHost } from '../../../tools/lib/staticServer.mjs';

const root = path.resolve('output/space-frigate');
const kind = Number(process.argv[2] ?? 4), seed = Number(process.argv[3] ?? 1);
const out = path.join(root, `weather-${kind}`);
const held = (process.env.WEATHER_ONLY ?? (kind === 5 ? 'clear,overcast,snow' : 'clear,overcast,rain,storm')).split(',');
const angle = process.platform === 'win32' ? 'd3d11' : process.platform === 'darwin' ? 'metal' : 'swiftshader';
await mkdir(out, { recursive: true });
const server = await serveHost(path.join(root, 'web'));
const browser = await chromium.launch({ headless: true, args: [`--use-angle=${angle}`, '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const problems = [], shots = [];
try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => problems.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text().slice(0, 300)); });
    if (process.env.WEATHER_LEVEL) await page.addInitScript((mode) => { try { localStorage.setItem('space-frigate:graphics', JSON.stringify({ mode, off: [] })); } catch { /* no storage */ } }, process.env.WEATHER_LEVEL);
    await page.goto(`http://127.0.0.1:${server.address().port}/?headless&seed=${seed}`, { waitUntil: 'load', timeout: 300000 });
    await page.waitForFunction(() => window.__estellaCooked?.facts().ready, null, { timeout: 600000, polling: 1000 });
    await page.waitForFunction(() => window.__spaceHud?.ready, null, { timeout: 300000, polling: 1000 });
    await page.evaluate(() => { window.__spaceHud.foes.peace = true; window.__spaceHud.planetWeather.turn = 4; });
    const system = await page.evaluate((k) => { for (let i = 1; i < 400; i++) if (window.__spaceHud.kindAt(i) === k) return i; return -1; }, kind);
    await page.evaluate(() => window.__estellaCooked.setPaused(true));
    const step = (n) => page.evaluate((frames) => window.__estellaCooked.step(frames), n);
    const fall = () => page.evaluate(() => { const f = window.__spaceHud.fall; return { stage: f.stage, altitude: Math.round(f.altitude), ground: Math.round(f.ground) }; });
    const tap = async (key) => { await page.keyboard.down(key); await step(2); await page.keyboard.up(key); await step(2); };
    const until = async (test, most) => { for (let frames = 0; frames < most; frames += 15) { if (test(await fall())) return true; await step(15); } return false; };
    await page.mouse.move(800, 450);
    await step(60);
    await tap('Digit2');
    await page.evaluate((to) => { const s = window.__spaceHud.ship; s.bound = to; s.jump = 0; s.jumps++; }, system);
    for (let frames = 0; frames < 900 && (await page.evaluate(() => window.__spaceHud.ship.jump)) >= 0; frames += 30) await step(30);
    await tap('KeyW');
    await tap('KeyP');
    if (!(await until((f) => f.stage === 'surface', 60 * 400))) problems.push('never reached the surface');
    // Down to a height over the ground, and round the planet, by hand: the planet is moved, as flying moves it.
    const lower = (above) => page.evaluate((h) => {
        const f = window.__spaceHud.fall, c = f.centre, d = Math.hypot(c.x, c.y, c.z), k = (d - (f.altitude - h)) / d;
        f.centre = { x: c.x * k, y: c.y * k, z: c.z * k };
    }, above);
    const turn = (a) => page.evaluate((angle) => {
        const f = window.__spaceHud.fall, c = f.centre, cos = Math.cos(angle), sin = Math.sin(angle);
        f.centre = { x: c.x, y: c.y * cos - c.z * sin, z: c.y * sin + c.z * cos };
    }, a);
    await tap('KeyZ');
    await step(120);
    let found = false;
    for (let n = 0; n < 500 && !found; n++) { await turn(0.004); await step(1); await lower(400); found = (await fall()).ground < -4; }
    if (!found) problems.push('no sea was found');
    await lower(70);
    await step(300);
    await lower(70);
    const view = (to) => page.evaluate((v) => window.__spaceView(v), to);
    for (const name of held) {
        await page.evaluate((w) => { window.__spaceHud.planetWeather.force = w; }, name);
        // The turn to it, and long enough in it for the ground to wet and the rain to be falling.
        await step(60 * 14);
        await lower(70);
        for (const [shot, to] of [['shore', { yaw: 0.5, pitch: 0.1, distance: 190, height: 18, along: 0 }], ['sea', { yaw: 3.3, pitch: 0.08, distance: 190, height: 10, along: 0 }]]) {
            await view(to);
            await step(40);
            await page.screenshot({ path: path.join(out, `${name}-${shot}.png`), timeout: 60000 });
            const f = await page.evaluate(() => { const c = window.__estellaCooked.facts(); return { gpuMs: +c.gpuMs.toFixed(2), draws: c.gpuDraws }; });
            shots.push({ weather: name, shot, ...(await fall()), ...f });
        }
    }
} catch (err) {
    problems.push(String(err?.stack ?? err));
} finally {
    await browser.close();
    server.close();
}
console.log(JSON.stringify({ shots, problems: [...new Set(problems)] }, null, 1));
if (problems.length > 0) process.exitCode = 1;
