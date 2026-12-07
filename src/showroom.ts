import { Light, Transform } from 'esengine';
import type { Entity, World } from 'esengine';
import type { Rig } from './director';
import { lookRotation } from './flight';
import { foes } from './raiders';
import { ship } from './shipState';

type V = readonly [number, number, number];

/** Where the dry dock stands in the scene (tools/generate.py HANGAR): far above the field, where nothing of the voyage goes. */
export const DOCK: V = [0, 9000, 0];

export interface Shot { name: string; look: string; from: V; to: V; at: V; fov: number; seconds: number }

/**
 * The views of her in the dry dock, each of something the engine does to the picture there, in the dock's own coordinates
 * (she lies at its origin, bow toward its mouth at +z): the camera goes from `from` to `to` over `seconds`, looking at `at`.
 */
export const SHOTS: readonly Shot[] = [
    { name: 'THE BERTH', look: 'A HALL LIT BY ITS OWN LAMPS, THE SUN COMING IN AT ITS MOUTH', from: [34, 26, 92], to: [26, 17, 56], at: [0, 2, 6], fov: 52, seconds: 9 },
    { name: 'PLANAR REFLECTION', look: 'THE POLISHED DECK DRAWS HER AGAIN FROM BELOW, AND THE LAMPS OVER HER', from: [36, -16.5, 84], to: [27, -17.2, 46], at: [0, -3, -8], fov: 44, seconds: 9 },
    { name: 'GLOBAL ILLUMINATION', look: 'SUNLIGHT OFF THE DECK AND THE PAINTED STORES LIGHTS WHAT NO LAMP REACHES', from: [-4, 26, -70], to: [-14, 20, -46], at: [-36, -12, -28], fov: 46, seconds: 9 },
    { name: 'CONTACT SHADOWS', look: 'EVERY TURRET AND PLATE STANDS ON ITS OWN SHADOW', from: [24, 22, 40], to: [16, 19, 14], at: [0, 9, 22], fov: 36, seconds: 9 },
    { name: 'LOCAL EXPOSURE', look: 'THE DIM BACK OF THE HALL AND THE SUNLIT MOUTH, BOTH SEEN', from: [-36, 17, -68], to: [-35, 15.5, -38], at: [12, -2, 96], fov: 56, seconds: 9 },
];

/** `asked` is raised by a button on the glass, for a hand with no keyboard; the key is read where the camera is placed. */
export const showroom = { on: false, asked: false, since: 0, shot: 0, name: '', look: '', beacon: 0 };

/** How the hall is lit, as shares of what the scene gives its lamps and the way the sun comes in: a check may try others before she is shown. */
export const DOCK_LIGHT = { lamps: 1, sky: 0.1, sun: [-0.14, -0.28, -0.95] as [number, number, number] };

/** Whether she can be shown there now: not while she is jumping, down on a world, or in a sector with other pilots. */
export const dockOpen = (online: boolean): boolean => !online && !ship.away && ship.jump < 0;

/**
 * The dry dock: asked for, the hall is switched on, raiders are held off, and the camera goes round her there until it is
 * asked for again. What it returns is the camera for this frame, about the ship at the scene's origin like any other, or
 * null while she is at sea.
 */
export function createShowroom(world: World): (dt: number, asked: boolean, open: boolean) => Rig | null {
    let hall: Entity | null = null, beacons: Entity[] = [];
    let peace = false, lit = -1;
    // The hall's own light: the sun in at its mouth, low and from one side, and next to nothing from the sky or the planet,
    // whose lights cast no shadow and would come through its walls. What the voyage had is put back when she leaves.
    const fills = (): Record<string, number> => ({ Sky: DOCK_LIGHT.sky, Rim: 0, PlanetShine: 0 });
    const lamps = new Map<Entity, number>();
    let kept: { sun: { x: number; y: number; z: number; w: number }; fills: Record<string, number> } | null = null;
    const relight = (on: boolean): void => {
        const sun = world.findEntityByName('Sun');
        if (sun === null) return;
        if (on) {
            kept = { sun: { ...world.get(sun, Transform).rotation }, fills: {} };
            world.update(sun, Transform, (t) => { t.rotation = lookRotation([0, 0, 0], [...DOCK_LIGHT.sun]); });
        } else if (kept) {
            const was = kept.sun;
            world.update(sun, Transform, (t) => { t.rotation = was; });
        }
        for (const [name, dim] of Object.entries(fills())) {
            const fill = world.findEntityByName(name);
            if (fill === null || !kept) continue;
            if (on) kept.fills[name] = world.get(fill, Light).intensity;
            const to = on ? dim : kept.fills[name] ?? 1;
            world.update(fill, Light, (l) => { l.intensity = to; });
        }
        if (!on) kept = null;
        if (on) {
            for (let i = 0; ; i++) {
                const lamp = world.findEntityByName(`HangarLamp${i}`) ?? world.findEntityByName(`HangarWalkLamp${i - 6}`);
                if (lamp === null) break;
                if (!lamps.has(lamp)) lamps.set(lamp, world.get(lamp, Light).intensity);
                const to = lamps.get(lamp)! * DOCK_LIGHT.lamps;
                world.update(lamp, Light, (l) => { l.intensity = to; });
            }
        }
    };
    const set = (on: boolean): void => {
        showroom.on = on;
        showroom.since = ship.time;
        if (hall !== null) world.setEntitySelfActive(hall, on);
        relight(on);
        if (on) { peace = foes.peace; foes.peace = true; } else foes.peace = peace;
    };
    return (_dt, asked, open) => {
        if (hall === null) {
            hall = world.findEntityByName('Hangar');
            if (hall === null) return null;
            beacons = [0, 1].map((i) => world.findEntityByName(`HangarBeacon${i}`)).filter((e): e is Entity => e !== null);
            world.setEntitySelfActive(hall, false);
        }
        if (showroom.on && !open) set(false);
        else if (asked && (open || showroom.on)) set(!showroom.on);
        if (!showroom.on) return null;

        const since = ship.time - showroom.since;
        const whole = SHOTS.reduce((sum, shot) => sum + shot.seconds, 0);
        let left = since % whole, index = 0;
        while (left >= SHOTS[index]!.seconds) { left -= SHOTS[index]!.seconds; index++; }
        const shot = SHOTS[index]!;
        Object.assign(showroom, { shot: index, name: shot.name, look: shot.look });
        // The mouth's beacons turn: one, then the other. In tenths, so a light is written a few times a second.
        const beat = Math.round(Math.max(0, Math.sin(ship.time * 2.6)) * 10) / 10;
        if (beat !== lit) {
            lit = beat;
            beacons.forEach((beacon, i) => world.update(beacon, Light, (l) => { l.intensity = 3 * (i === 0 ? beat : Math.round(Math.max(0, -Math.sin(ship.time * 2.6)) * 10) / 10); }));
        }
        showroom.beacon = beat;
        const k = left / shot.seconds, eased = k * k * (3 - 2 * k);
        const eye = shot.from.map((c, i) => DOCK[i]! + c + (shot.to[i]! - c) * eased) as unknown as [number, number, number];
        return { eye, target: [DOCK[0] + shot.at[0], DOCK[1] + shot.at[1], DOCK[2] + shot.at[2]], fov: shot.fov };
    };
}
