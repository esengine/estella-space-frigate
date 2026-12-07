import { chromium } from 'playwright';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { serveHost } from '../../../tools/lib/staticServer.mjs';

// Where the time of making the models on a first visit goes: for each model, how long each stage of its bake stood, read from
// what the bake workers say as they work. BAKE_CORES sets how many cores the page is told it has (2 gives one worker, so the
// figures add up to the whole of the work); BAKE_SIZE asks for a map size, as `?bake=` does.
const root = path.resolve('output/space-frigate');
const out = path.join(root, 'frames');
const angle = process.platform === 'win32' ? 'd3d11' : process.platform === 'darwin' ? 'metal' : 'swiftshader';
const cores = Number(process.env.BAKE_CORES ?? 0);
const size = process.env.BAKE_SIZE ? `&bake=${process.env.BAKE_SIZE}` : '';
await mkdir(out, { recursive: true });
const server = await serveHost(path.join(root, process.env.SPACE_WEB ?? 'web'));
const context = await chromium.launchPersistentContext(await mkdtemp(path.join(tmpdir(), 'space-bake-')), { headless: true, viewport: { width: 1920, height: 1080 }, args: [`--use-angle=${angle}`, '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling'] });
const page = await context.newPage();
await page.addInitScript((told) => {
    if (told > 0) Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => told });
    const log = (globalThis.__bakeLog = { asks: {}, events: [] });
    const Real = globalThis.Worker;
    globalThis.Worker = class extends Real {
        constructor(...args) {
            super(...args);
            // Only the model baker's workers: the engine's other workers number their messages too.
            this.bakes = /model-bake/.test(String(args[0]));
            if (!this.bakes) return;
            this.addEventListener('message', (event) => {
                const reply = event.data;
                if (!reply || typeof reply.id !== 'number') return;
                log.events.push({ id: reply.id, at: performance.now(), stage: reply.stage ?? (reply.mesh ? 'mesh-done' : reply.maps ? 'maps-done' : 'error'), ...(reply.maps ? { maps: reply.maps.map((m) => [m.name, m.size]) } : {}), ...(reply.mesh ? { meshBytes: reply.mesh.byteLength } : {}) });
            });
        }
        postMessage(ask, ...rest) {
            if (this.bakes && ask && typeof ask.id === 'number') log.asks[ask.id] = { model: ask.model, part: ask.part, at: performance.now(), limit: ask.limit };
            return super.postMessage(ask, ...rest);
        }
    };
}, cores);
const began = Date.now();
await page.goto(`http://127.0.0.1:${server.address().port}/?seed=1${size}`, { waitUntil: 'load', timeout: 300000 });
await page.waitForFunction(() => (globalThis.__spaceLoad?.settledAt ?? 0) > 0, null, { timeout: 1800000, polling: 250 });
const wall = Date.now() - began;
const { log, load, names } = await page.evaluate(async () => ({
    log: globalThis.__bakeLog,
    load: { bakedAt: globalThis.__spaceLoad.bakedAt, settledAt: globalThis.__spaceLoad.settledAt },
    names: await fetch('model-bakes.json').then((r) => r.json()).then((f) => f.models.map((m) => m.source.replace(/^.*\//, '').replace(/\.esmodel$/, '')), () => []),
}));
// A stage lasts from its first word to the first word of the next stage (or to the reply that ends the ask).
const stages = {}, models = [];
for (const [id, ask] of Object.entries(log.asks)) {
    const events = log.events.filter((e) => e.id === Number(id)).sort((a, b) => a.at - b.at);
    if (events.length === 0) continue;
    const row = { model: names[ask.model] ?? `#${ask.model}`, part: ask.part, waitedMs: Math.round(events[0].at - ask.at), tookMs: Math.round(events[events.length - 1].at - events[0].at), stages: {} };
    for (let i = 0; i < events.length - 1; i++) {
        const stage = events[i].stage, ms = events[i + 1].at - events[i].at;
        row.stages[stage] = Math.round((row.stages[stage] ?? 0) + ms);
        stages[stage] = (stages[stage] ?? 0) + ms;
    }
    const last = events[events.length - 1];
    if (last.maps) row.maps = last.maps;
    if (last.meshBytes) row.meshBytes = last.meshBytes;
    models.push(row);
}
models.sort((a, b) => b.tookMs - a.tookMs);
const work = Object.values(stages).reduce((s, v) => s + v, 0);
const report = { cores: cores || 'as the machine has', limit: Object.values(log.asks)[0]?.limit, wallClockToPlayableMs: wall, modelsMadeMs: load.bakedAt, workMs: Math.round(work), byStage: Object.fromEntries(Object.entries(stages).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, `${Math.round(v)} ms (${((v / work) * 100).toFixed(0)}%)`])), models };
console.log(JSON.stringify({ ...report, models: undefined }, null, 1));
for (const m of models.filter((r) => r.tookMs > 200)) console.log(`${m.model.padEnd(16)} ${m.part.padEnd(5)} ${String(m.tookMs).padStart(6)} ms  ${JSON.stringify(m.stages)}${m.maps ? ` maps ${m.maps[0][1]}` : ''}`);
await writeFile(path.join(out, `bake-${cores || 'all'}${process.env.BAKE_SIZE ? `-${process.env.BAKE_SIZE}` : ''}.json`), JSON.stringify(report, null, 2));
await context.close();
server.close();
