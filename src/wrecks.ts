import { Breakable, Parent, Transform, getComponent } from 'esengine';
import type { App, Entity, World } from 'esengine';
import { Physics3D } from 'esengine/physics3d';
import { HULL_BOXES } from './collision';
import { helm, type Vec } from './helm';
import { FIELD_DRIFT, ship } from './shipState';

type Quat = { x: number; y: number; z: number; w: number };

export const WRECK = { kinds: ['a', 'b', 'c'], each: 2, lifetime: 9, burst: 1.1, away: 0.5, spin: 1.8 } as const;

/** What has broken and been thrown, for a check to read. */
export const wrecks = { ready: false, solid: false, broken: 0, thrown: 0, afloat: 0, hull: 0 };

const turn = (q: Quat, v: Vec): Vec => {
    const tx = 2 * (q.y * v.z - q.z * v.y), ty = 2 * (q.z * v.x - q.x * v.z), tz = 2 * (q.x * v.y - q.y * v.x);
    return { x: v.x + q.w * tx + q.y * tz - q.z * ty, y: v.y + q.w * ty + q.z * tx - q.x * tz, z: v.z + q.w * tz + q.x * ty - q.y * tx };
};

interface Wreck { entity: Entity; kind: number; since: number; at: Vec; size: number; root: Entity | null }

/**
 * A rock the beam has had breaks into the pieces it was cut into when it was made (its model's `fracture` step): the
 * engine's `Breakable` puts them where it stood, and here each is thrown as a body of the 3D world, out from the middle
 * and away from the ship, turning, carried on the way the field was drifting past her; her own hull is solid to them.
 * The rock itself is put back in the field at once, so what breaks is one of a few stand-ins, put where the rock was.
 */
export function createWrecks(app: App, world: World): { shatter(index: number, rock: Entity): void; update(time: number): void } {
    const body = getComponent('RigidBody3D'), box = getComponent('BoxCollider3D');
    const pool: Wreck[] = [];
    const thrown = new Set<Entity>(), hull = new Set<Entity>();
    let seed = 20261207;
    const roll = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    const world3d = () => (app.hasResource(Physics3D) ? app.getResource(Physics3D) : null);

    const build = (): void => {
        if (!body || !box) return;
        for (const [kind, letter] of WRECK.kinds.entries()) {
            for (let i = 0; i < WRECK.each; i++) {
                const entity = world.spawn(`Wreck${letter.toUpperCase()}${i}`);
                world.insert(entity, Transform, {});
                world.insert(entity, Breakable, { pieces: `assets/models/rock-${letter}_pieces.esprefab`, burst: 0, lifetime: WRECK.lifetime });
                pool.push({ entity, kind, since: -100, at: { x: 0, y: 0, z: 0 }, size: 1, root: null });
            }
        }
        const frigate = world.findEntityByName('Ship');
        if (frigate !== null) {
            HULL_BOXES.forEach((b, i) => {
                const part = world.spawn(`HullBody${i}`);
                world.insert(part, Transform, { position: { x: (b[0]! + b[3]!) / 2, y: (b[1]! + b[4]!) / 2, z: (b[2]! + b[5]!) / 2 } });
                world.setParent(part, frigate);
                world.insert(part, body, { bodyType: 1 });
                world.insert(part, box, { halfExtents: { x: (b[3]! - b[0]!) / 2, y: (b[4]! - b[1]!) / 2, z: (b[5]! - b[2]!) / 2 } });
                hull.add(part);
            });
        }
        wrecks.hull = hull.size;
        wrecks.ready = true;
    };

    const shatter = (index: number, rock: Entity): void => {
        // Without a 3D world its pieces would stand where they were put: the rock goes as it always did.
        if (!wrecks.ready || world3d() === null) return;
        const kind = index % WRECK.kinds.length;
        const free = pool.filter((w) => w.kind === kind).sort((a, b) => a.since - b.since)[0];
        if (!free || world.get(free.entity, Breakable).broken) return;
        const t = world.get(rock, Transform);
        const size = t.scale.x, at = { ...t.position };
        world.update(free.entity, Transform, (to) => { to.position = at; to.rotation = { ...t.rotation }; to.scale = { ...t.scale }; });
        world.update(free.entity, Breakable, (b) => { b.broken = true; });
        Object.assign(free, { since: ship.time, at, size, root: null });
        wrecks.broken++;
    };

    const update = (time: number): void => {
        if (!wrecks.ready) { if (world.findEntityByName('Ship') !== null) build(); return; }
        const physics = world3d();
        wrecks.solid = physics !== null;
        if (physics === null || !body) return;
        // A stand-in whose pieces have had their time is whole again, which is to say gone, and can be used again.
        for (const wreck of pool) {
            if (wreck.since > -100 && time - wreck.since > WRECK.lifetime + 0.5 && world.get(wreck.entity, Breakable).broken) {
                world.update(wreck.entity, Breakable, (b) => { b.broken = false; });
                wreck.root = null;
            }
        }
        for (const piece of [...thrown]) if (!world.valid(piece)) thrown.delete(piece);
        const drift = ship.speed * FIELD_DRIFT;
        let afloat = 0;
        for (const piece of world.getEntitiesWithComponents([body, Parent])) {
            if (hull.has(piece)) continue;
            afloat++;
            if (thrown.has(piece)) continue;
            const root = world.get(piece, Parent).entity;
            const base = world.get(root, Transform);
            // Whose pieces these are: the stand-in broken where their root was put.
            const wreck = pool.find((w) => w.root === root) ?? pool.filter((w) => w.root === null && time - w.since < 2)
                .sort((a, b) => Math.hypot(a.at.x - base.position.x, a.at.y - base.position.y, a.at.z - base.position.z) - Math.hypot(b.at.x - base.position.x, b.at.y - base.position.y, b.at.z - base.position.z))[0];
            if (!wreck) { thrown.add(piece); continue; }
            wreck.root = root;
            const local = world.get(piece, Transform).position;
            const out = turn(base.rotation, { x: local.x * base.scale.x, y: local.y * base.scale.y, z: local.z * base.scale.z });
            const far = Math.hypot(out.x, out.y, out.z) || 1, from = Math.hypot(wreck.at.x, wreck.at.y, wreck.at.z) || 1;
            const way = { x: out.x / far + (wreck.at.x / from) * WRECK.away, y: out.y / far + (wreck.at.y / from) * WRECK.away, z: out.z / far + (wreck.at.z / from) * WRECK.away };
            const speed = WRECK.burst * wreck.size * (0.55 + 0.9 * roll());
            const velocity = { x: way.x * speed - helm.forward.x * drift, y: way.y * speed - helm.forward.y * drift, z: way.z * speed - helm.forward.z * drift };
            // The world makes a body on its next step: until then there is nothing to throw, and it is asked again.
            if (!physics.setLinearVelocity(piece, velocity)) continue;
            physics.setAngularVelocity(piece, { x: (roll() - 0.5) * 2 * WRECK.spin, y: (roll() - 0.5) * 2 * WRECK.spin, z: (roll() - 0.5) * 2 * WRECK.spin });
            thrown.add(piece);
            wrecks.thrown++;
        }
        wrecks.afloat = afloat;
    };

    return { shatter, update };
}
