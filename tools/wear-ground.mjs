// Running water worked on a ground: the engine's own `wear` (pipeline/src/land/landDrainage.ts, the land tools' step of that name),
// run over a grid of heights tools/generate.py hands it. Valleys are cut where the ground's water gathers, each a branch of the one
// it runs into, their sides fall back to a slope they can stand at, and what lies under the sea is left as it is.
//   node tools/wear-ground.mjs <in.f32> <out.f32> <side> <cell> <amount> <repose> <sea> <seed>
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const [from, to, side, cell, amount, repose, sea, seed] = process.argv.slice(2);
const esbuild = createRequire(path.join(REPO, 'pipeline/package.json'))('esbuild');
const source = readFileSync(path.join(REPO, 'pipeline/src/land/landDrainage.ts'), 'utf8');
const dir = mkdtempSync(path.join(tmpdir(), 'wear-'));
try {
    const built = path.join(dir, 'landDrainage.mjs');
    writeFileSync(built, esbuild.transformSync(source, { loader: 'ts', format: 'esm' }).code);
    const { wearLand } = await import(pathToFileURL(built).href);
    const bytes = readFileSync(from), n = Number(side);
    const h = new Float32Array(bytes.buffer, bytes.byteOffset, n * n);
    const worn = wearLand(Float32Array.from(h), n, Number(cell), Number(cell), { amount: Number(amount), repose: Number(repose), seed: Number(seed), sea: Number(sea) });
    writeFileSync(to, Buffer.from(worn.buffer, worn.byteOffset, worn.byteLength));
} finally {
    rmSync(dir, { recursive: true, force: true });
}
