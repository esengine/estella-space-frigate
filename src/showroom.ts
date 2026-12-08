import { Light, Material, MeshRenderer, Particle, PostProcessVolume, Transform, Weather, pendingShaders } from 'esengine';
import type { App, Entity, PostProcessVolumeData, World } from 'esengine';
import { TerrainsRes } from 'esengine/terrain';
import { WatersRes } from 'esengine/water';
import { WorldGen, WorldSurface, registerWorldRules } from 'esengine/worldgen';
import { ANCHORAGE_SHAPE } from './anchorageShape';
import type { Rig } from './director';
import { floraRules } from './flora';
import type { PlanetSpec } from './planetSpec';
import { lookRotation } from './flight';
import { foes } from './raiders';
import { ship } from './shipState';

type V = readonly [number, number, number];

/** Where the dry dock stands in the scene (tools/generate.py HANGAR): far above the field, where nothing of the voyage goes. */
export const DOCK: V = [0, 9000, 0];

/**
 * What the island grows, said the way a planet's growth is (planetSpec.ts): a wet island of oak and birch with pine on its heights,
 * in the green its turf is painted, at a size that stands right beside a ship a hundred metres long.
 */
const ISLAND_GROWTH: PlanetSpec = {
    sea: true, lush: 0.85, wet: 0.62, size: 1, treeLine: 150, trees: { oak: 1, birch: 0.6, pine: 0.3 }, rocky: 0.25, stone: 1.2,
    leaf: { r: 1, g: 1, b: 1, a: 1 }, rock: { r: 0.72, g: 0.68, b: 0.62, a: 1 }, grass: { r: 0.24, g: 0.36, b: 0.11, a: 1 },
    bloom: { r: 1.15, g: 0.9, b: 0.35, a: 1 }, flowers: 0.5,
};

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

/** Where the sea anchorage stands in the scene (tools/generate.py ANCHORAGE): its sea's level, far above the field like the dock. */
export const ANCHORAGE: V = ANCHORAGE_SHAPE.at;

/**
 * The views of her at anchor, each of something the engine's water does, in the anchorage's own coordinates: the sea's level is
 * nought, she lies at its origin with her bow to +z, and the way out to the open sea is toward +x and +z. In the order the weather
 * suits: the bay, the surf, the rings and the swell in the clear, then the rain and the view from under it.
 */
/** The view along the beach: from in the surf, low over the white water, looking along the rows of it. */
function shore(): Shot {
    const [bx, bz] = ANCHORAGE_SHAPE.beach, far = Math.hypot(bx, bz) || 1;
    const out = [-bx / far, -bz / far], along = [-out[1]!, out[0]!];
    const at = (off: number, by: number, y: number): V => [bx + out[0]! * off + along[0]! * by, y, bz + out[1]! * off + along[1]! * by];
    return { name: 'THE SHORE', look: 'THE SWELL BREAKS WHERE THE WATER IS TOO SHALLOW TO CARRY IT, AND RUNS IN AS ROWS OF WHITE WATER', from: at(52, -68, 5), to: at(50, -47, 3.5), at: at(31, 71, 0.5), fov: 55, seconds: 9 };
}

export const SEA_SHOTS: readonly Shot[] = [
    { name: 'THE ANCHORAGE', look: 'ONE SEA BAKED FROM THE GROUND UNDER IT: DEEP IN THE BAY, SHOALING TO THE BEACH, OPEN TO THE HORIZON', from: [-250, 64, -330], to: [-196, 44, -252], at: [10, 4, 30], fov: 50, seconds: 9 },
    shore(),
    { name: 'RINGS ON THE WATER', look: 'HER ENGINES IDLE AT THE WATERLINE AND THE WATER CARRIES IT OFF AS WATER DOES: A TRAIN OF RINGS, THE LONG ONES OUT IN FRONT', from: [38, 9, -118], to: [26, 7, -104], at: [0, 0.2, -74], fov: 46, seconds: 9 },
    { name: 'THE SWELL', look: 'THE WAVES ARE GEOMETRY, AND SHE AND THE BUOYS RIDE THE HEIGHT THE SEA IS DRAWN WITH', from: [156, 5.5, 196], to: [132, 4.2, 158], at: [44, 6, 60], fov: 40, seconds: 9 },
    { name: 'RAIN ON THE WATER', look: 'THE WEATHER TURNS: THE SEA GREYS AND ROUGHENS, AND EVERY DROP LEAVES ITS RING', from: [70, 15, -44], to: [52, 10, -72], at: [8, 0, -28], fov: 40, seconds: 9 },
    { name: 'UNDER THE SURFACE', look: 'THE SAME WATER FROM BELOW: THE SUN IN SHAFTS, THE SURFACE A CEILING, AND THE DEEP GOING DARK UNDER HER', from: [30, 3, 26], to: [22, -4, 12], at: [0, -1, -10], fov: 55, seconds: 9 },
];

export type Place = 'dock' | 'anchorage';
export const PLACES: Record<Place, { title: string; at: V; shots: readonly Shot[] }> = {
    dock: { title: 'DRY DOCK', at: DOCK, shots: SHOTS },
    anchorage: { title: 'SEA ANCHORAGE', at: ANCHORAGE, shots: SEA_SHOTS },
};

/** `asked` names a place asked for by a button on the glass, for a hand with no keyboard; the keys are read where the camera is placed. */
export const showroom = { on: false, place: 'dock' as Place, asked: '' as Place | '', since: 0, shot: 0, shots: SHOTS.length, title: '', name: '', look: '', into: 0, beacon: 0, afloat: 0, heave: 0, veil: 0, making: 0, waiting: '', line: [] as number[][], spray: 0 };

/**
 * How the anchorage is lit and what its sky does: the sun's way, what the sky gives, how deep her keel lies, and the weather it
 * goes through (the engine's presets, each held for `hold` seconds and turned to the next over `turn`: once round is all the
 * views once). `force` holds one of them for a check to look at, and `water` is laid over the sea's material for a check to try
 * another water before it is written down.
 */
export const SEA_LOOK = {
    sun: [-0.52, -0.5, -0.69] as [number, number, number], sky: 0.5, reflection: 1,
    seat: 4, patience: 120, haze: 0.00016, drops: 0.03, spray: 0, drive: 255, line: [] as number[], air: {} as Record<string, number>, off: [] as string[], water: {} as Record<string, number>, weather: 'clear,clear,rain', hold: 14, turn: 4, force: '',
};

/** How the hall is lit, as shares of what the scene gives its lamps and the way the sun comes in: a check may try others before she is shown. */
export const DOCK_LIGHT = { lamps: 1, sky: 0.1, sun: [-0.14, -0.28, -0.95] as [number, number, number] };

/** Whether she can be shown there now: not while she is jumping, down on a world, or in a sector with other pilots. */
export const dockOpen = (online: boolean): boolean => !online && !ship.away && ship.jump < 0;

/**
 * The dry dock: asked for, the hall is switched on, raiders are held off, and the camera goes round her there until it is
 * asked for again. What it returns is the camera for this frame, about the ship at the scene's origin like any other, or
 * null while she is at sea.
 */
export function createShowroom(app: App, hideSpace: (hidden: boolean) => void, tint: (spec: PlanetSpec | null) => void): (dt: number, asked: Place | '', open: boolean) => Rig | null {
    const world: World = app.world;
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
    // The anchorage: its ground and water stand in the scene by themselves, and are switched on with what lies in the bay.
    const SEA = ['AnchorageGround', 'AnchorageWater', 'AnchorageSea', 'Anchorage'];
    // What grows on the island: the rules a planet's woods are laid out by (flora.ts), over the island's own ground and above its
    // own sea, at an island's grain. The engine lays them out while the place is shown and takes them away with it.
    const ISLAND = 'space-frigate:flora:anchorage';
    registerWorldRules(floraRules(ISLAND, ISLAND_GROWTH, { level: ANCHORAGE[1], grain: 0.14 }));
    let sea: Entity[] = [], moored: Entity | null = null, buoys: Array<{ body: Entity; lamp: Entity | null; x: number; z: number }> = [];
    let daylight: { volume: PostProcessVolumeData; sun: Record<string, unknown>; sunTurn: { x: number; y: number; z: number; w: number }; lights: Record<string, Record<string, unknown>> } | null = null;
    let weather: Entity | null = null, forced = '', blink = -1;
    const ride = { y: 0, pitch: 0, roll: 0 };
    const NOZZLES = [-15, -5, 5, 15], due = NOZZLES.map((_, i) => 0.2 * i);
    const PRESETS = ['clear', 'mist', 'overcast', 'rain', 'storm', 'snow'];
    // Day over the sea, on the lens the voyage uses: the engine's sky and its haze in place of the stars, the sun from over the
    // open water. The weather is the engine's too, and turns the sun, the sky, the fog, the rain and the sea's own state together.
    const daylit = (on: boolean): void => {
        const camera = world.findEntityByName('Camera'), sun = world.findEntityByName('Sun');
        if (camera === null || sun === null) return;
        if (on) {
            const volume = world.get(camera, PostProcessVolume);
            daylight = { volume, sun: { ...world.get(sun, Light) }, sunTurn: { ...world.get(sun, Transform).rotation }, lights: {} };
            // The voyage's lens is made for a black sky: hard contrast, a wide glow round every light, grain, and an edge drawn round every
            // bright point (which rings each glint of the sun on the water in black). By day it is put by.
            const effects = volume.effects.filter((e) => e.type !== 'skyAtmosphere' && e.type !== 'heightFog').map((e) => {
                if (e.type === 'nebula' || e.type === 'starfield' || e.type === 'filmGrain' || e.type === 'sharpen') return { ...e, enabled: false };
                if (e.type === 'bloom') return { ...e, uniforms: { ...e.uniforms, u_threshold: 1, u_intensity: 0.25 } };
                if (e.type === 'colorGrade') return { ...e, uniforms: { ...e.uniforms, u_exposure: 0, u_contrast: 1.04, u_saturation: 1.05 } };
                if (e.type === 'vignette') return { ...e, uniforms: { ...e.uniforms, u_intensity: 0.2 } };
                return e;
            });
            const lens = [
                { type: 'skyAtmosphere', enabled: true, uniforms: {
                    u_planetRadius: 0, u_unitsPerKm: 1000, u_altitude: 0.02, u_intensity: 1.1, u_haze: 0.6, u_clouds: 0.3, u_cloudBase: 1.8, u_cloudThickness: 1.2,
                    u_lightScene: 1, u_panorama: 0, u_groundAlbedo: 0.2, u_sunBrightness: 30, u_followSun: 1, ...SEA_LOOK.air } },
                { type: 'heightFog', enabled: true, uniforms: {
                    u_density: SEA_LOOK.haze, u_heightFalloff: 0.004, u_baseHeight: ANCHORAGE[1], u_planetRadius: 0, u_startDistance: 300, u_maxOpacity: 0.85, u_followSun: 1, u_inscatter: 0.7, u_skyFog: 0.3 },
                  colors: { u_fogColor: { r: 0.62, g: 0.73, b: 0.86, a: 1 } } },
                ...effects,
                // The eye's own adjustment, which the weather leans on: without it a wet sky is a dark picture.
                { type: 'autoExposure', enabled: true, uniforms: { u_bias: 0, u_speedDown: 3, u_minEV: -2, u_maxEV: 2 } },
                // The weather says how hard it rains; this is how the drops look at this picture's exposure. At the engine's own
                // brightness each drop near the lens is a white bead and each streak a row of them.
                { type: 'rain', enabled: true, uniforms: { u_intensity: 0, u_wetness: 0, u_puddles: 0, u_wetGlint: 0.6, u_streakBrightness: SEA_LOOK.drops } },
            ];
            // `off` names effects a check leaves out, to see what each gives the picture.
            world.insert(camera, PostProcessVolume, { ...volume, effects: lens.map((e) => (SEA_LOOK.off.includes(e.type) ? { ...e, enabled: false } : e)) });
            world.update(sun, Transform, (t) => { t.rotation = lookRotation([0, 0, 0], [...SEA_LOOK.sun]); });
            for (const [name, to] of Object.entries({ Sky: { intensity: SEA_LOOK.sky, reflectionScale: SEA_LOOK.reflection, color: { r: 0.66, g: 0.78, b: 1, a: 1 } }, Rim: { intensity: 0 }, PlanetShine: { intensity: 0 } })) {
                const fill = world.findEntityByName(name);
                if (fill === null) continue;
                daylight.lights[name] = { ...world.get(fill, Light) };
                world.insert(fill, Light, { ...world.get(fill, Light), ...to });
            }
        } else if (daylight) {
            // The weather goes first, and what it was driving is put back as the voyage had it.
            if (weather !== null && world.valid(weather)) world.despawn(weather);
            weather = null;
            world.insert(camera, PostProcessVolume, daylight.volume);
            world.insert(sun, Light, daylight.sun as never);
            const was = daylight.sunTurn;
            world.update(sun, Transform, (t) => { t.rotation = was; });
            for (const [name, light] of Object.entries(daylight.lights)) {
                const fill = world.findEntityByName(name);
                if (fill !== null) world.insert(fill, Light, light as never);
            }
            daylight = null;
        }
    };
    // She and the buoys ride the sea: each is put at the height the water is drawn with there, and leans as it slopes.
    // Where a breaker's lip is going over, water is torn off it. Places round the eye are asked each frame whether a crest stands there
    // now (the engine's breaker at a place: how far through its beat it is, and how high it rises); where one does, taller than a
    // knee, drops leave the water there with the wave's own speed, fly on ahead of the crest and fall back into it.
    let mist: Entity | null = null;
    const spray = (dt: number, eye: readonly number[]): void => {
        const waters = app.getResource(WatersRes), particles = app.getResource(Particle);
        if (!waters || !particles || mist === null || SEA_LOOK.spray <= 0) return;
        const asked = Math.min(420, Math.round(20000 * dt * SEA_LOOK.spray));
        let fired = 0;
        for (let i = 0; i < asked && fired < 90; i++) {
            const turn = Math.random() * Math.PI * 2, far = 6 + 90 * Math.sqrt(Math.random());
            const x = eye[0]! + Math.cos(turn) * far, z = eye[2]! + Math.sin(turn) * far;
            const breaker = waters.sampleBreaker(x, z);
            if (!breaker || breaker.rise < 0.45 || (breaker.phase > 0.04 && breaker.phase < 0.97)) continue;
            const run = breaker.celerity * 0.75;
            particles.emitAt(mist, 5, { x, y: breaker.surface[1] + 0.1, z }, { velocity: { x: breaker.shoreward[0] * run, y: 0, z: breaker.shoreward[1] * run } });
            fired++;
        }
        showroom.spray += fired;
    };
    const float = (dt: number): void => {
        const waters = app.getResource(WatersRes);
        const level = ANCHORAGE[1], ease = Math.min(1, dt * 2.2);
        const h = (x: number, z: number): number => (waters?.heightAt(ANCHORAGE[0] + x, ANCHORAGE[2] + z) ?? level) - level;
        const tried = Object.entries(SEA_LOOK.water);
        if (tried.length) {
            const done = new Set<number>();
            for (const e of world.getEntitiesWithComponents([MeshRenderer])) {
                const m = world.get(e, MeshRenderer).material;
                if (!m || done.has(m) || Material.getUniform(m, 'u_causticRect') === undefined) continue;
                done.add(m);
                for (const [name, value] of tried) Material.setUniform(m, name, value);
            }
        }
        // A check may ask the sea what it is along a line (SEA_LOOK.line: from x, z to x, z in so many steps): how far from the
        // shore each place is, how deep, how high the surface stands there now, how much of a breaker, and the ripple on it.
        const line = SEA_LOOK.line;
        if (line.length === 5 && waters) {
            const rows: number[][] = [];
            for (let i = 0; i <= line[4]!; i++) {
                const x = line[0]! + (line[2]! - line[0]!) * i / line[4]!, z = line[1]! + (line[3]! - line[1]!) * i / line[4]!;
                const at = waters.sample(ANCHORAGE[0] + x, level, ANCHORAGE[2] + z), breaker = waters.sampleBreaker(ANCHORAGE[0] + x, ANCHORAGE[2] + z);
                rows.push([Math.round(waters.shoreAt(ANCHORAGE[0] + x, ANCHORAGE[2] + z) ?? 0), at ? Number(at.waterDepth.toFixed(1)) : -1, at ? Number((at.surface[1] - level).toFixed(2)) : 0, breaker ? Number(breaker.rise.toFixed(2)) : 0, breaker ? Number(breaker.strength.toFixed(2)) : 0, Number(waters.rippleAt(ANCHORAGE[0] + x, level, ANCHORAGE[2] + z).toFixed(3))]);
            }
            showroom.line = rows;
        }
        showroom.afloat = waters?.heightAt(ANCHORAGE[0], ANCHORAGE[2]) == null ? 0 : 1;
        if (moored !== null) {
            const bow = h(0, 46), stern = h(0, -46), port = h(-13, 0), starboard = h(13, 0);
            ride.y += ((bow + stern + port + starboard + 2 * h(0, 0)) / 6 - ride.y) * ease;
            ride.pitch += (-Math.atan2(bow - stern, 92) - ride.pitch) * ease;
            ride.roll += (Math.atan2(starboard - port, 26) - ride.roll) * ease;
            showroom.heave = ride.y;
            const qx = Math.sin(ride.pitch / 2), qz = Math.sin(ride.roll / 2), qw = Math.sqrt(Math.max(0, 1 - qx * qx - qz * qz));
            world.update(moored, Transform, (t) => { t.position = { x: 0, y: ride.y + SEA_LOOK.seat, z: 0 }; t.rotation = { x: qx, y: 0, z: qz, w: qw }; });
        }
        // Her engines idle, their nozzles at the waterline: each coughs now and then and pushes the water down under it, and the
        // engine's ripples carry that off as a train of rings (they follow the eye, so only a camera near her sees them). A push
        // held steady would only hold a dent in the water: it is the change that travels.
        if (waters) {
            NOZZLES.forEach((x, i) => {
                if ((due[i]! -= dt) > 0) return;
                due[i] = 1.6 + Math.random() * 1.6;
                waters.disturb(ANCHORAGE[0] + x, level, ANCHORAGE[2] - 57, 5, -1.8 * (0.7 + 0.3 * Math.random()));
            });
        }
        const beat = Math.round(Math.max(0, Math.sin(ship.time * 3.1)) ** 4 * 10) / 10;
        for (const buoy of buoys) {
            const at = waters?.sample(ANCHORAGE[0] + buoy.x, level, ANCHORAGE[2] + buoy.z);
            const n = at?.normal ?? [0, 1, 0], y = (at?.surface[1] ?? level) - level;
            const norm = Math.hypot(n[2], n[0], 1 + n[1]) || 1;
            world.update(buoy.body, Transform, (t) => { t.position = { x: buoy.x, y, z: buoy.z }; t.rotation = { x: n[2] / norm, y: 0, z: -n[0] / norm, w: (1 + n[1]) / norm }; });
            if (beat !== blink && buoy.lamp !== null) world.update(buoy.lamp, Light, (l) => { l.intensity = 2.4 * beat; });
        }
        blink = beat;
        if (weather !== null && SEA_LOOK.force !== forced && world.valid(weather)) {
            forced = SEA_LOOK.force;
            const held = PRESETS.indexOf(forced);
            if (held >= 0) world.update(weather, Weather, (w) => { w.sequence = ''; w.target = held; w.progress = 0; w.duration = 2; });
        }
    };
    // The sea is made when she comes to it: its ground read and paged in, its water baked from that ground, and the shaders both
    // draw with compiled. Until all of it is there the picture is veiled, and the views' clock is not started.
    let made = false, quiet = 0, came = 0, cameAt = 0;
    const making = (dt: number): void => {
        const terrains = app.getResource(TerrainsRes), waters = app.getResource(WatersRes);
        const left = (terrains?.toPrepare ?? 0) + pendingShaders(app) + (waters?.baking ? 1 : 0) + (waters?.heightAt(ANCHORAGE[0], ANCHORAGE[2]) == null ? 1 : 0);
        showroom.making = left;
        showroom.waiting = `ground ${terrains?.toPrepare ?? 0}  shaders ${pendingShaders(app)}  bake ${waters?.baking ? 1 : 0}  ${(app.wasmModule as { renderer_getPendingProgramLabels?: () => string } | null)?.renderer_getPendingProgramLabels?.().split(String.fromCharCode(10)).filter(Boolean).map((l) => l.replace(/, defines.*/, '')).join(' | ') ?? ''}`;
        quiet = left === 0 ? quiet + dt : 0;
        // A machine that never says it is done is shown what it has after a while, by the clock on the wall: the program the distant
        // water is drawn with is a long one, and a slow compiler has been seen to take most of a minute over it.
        if ((quiet > 0.5 && ship.time - came > 1.5) || performance.now() - cameAt > SEA_LOOK.patience * 1000) {
            made = true;
            // Its weather starts with the views, so each view has the sky it was made for.
            weather = world.spawn('AnchorageWeather');
            world.insert(weather, Weather, { preset: PRESETS.indexOf(SEA_LOOK.weather.split(',')[0]!), sequence: SEA_LOOK.weather, hold: SEA_LOOK.hold, duration: SEA_LOOK.turn, drive: SEA_LOOK.drive });
            forced = '';
        } else showroom.since = ship.time;
    };
    const set = (on: boolean, place: Place = showroom.place): void => {
        made = place === 'dock';
        quiet = 0;
        came = ship.time;
        cameAt = performance.now();
        showroom.veil = on && !made ? 1 : 0;
        showroom.on = on;
        showroom.place = place;
        showroom.since = ship.time;
        showroom.shots = PLACES[place].shots.length;
        showroom.title = PLACES[place].title;
        if (place === 'dock') {
            if (hall !== null) world.setEntitySelfActive(hall, on);
            relight(on);
        } else {
            for (const e of sea) world.setEntitySelfActive(e, on);
            const ground = world.findEntityByName('AnchorageGround');
            if (ground !== null) {
                if (on && !world.has(ground, WorldGen)) world.insert(ground, WorldGen, { rules: ISLAND, version: 1, world: 'anchorage', seed: 7, paintGround: false, surface: WorldSurface.Plane, seaLevel: ANCHORAGE[1], groundStep: 1.5 });
                else if (!on && world.has(ground, WorldGen)) world.remove(ground, WorldGen);
            }
            tint(on ? ISLAND_GROWTH : null);
            hideSpace(on);
            daylit(on);
        }
        if (on) { peace = foes.peace; foes.peace = true; } else foes.peace = peace;
    };
    return (dt, asked, open) => {
        if (hall === null) {
            hall = world.findEntityByName('Hangar');
            if (hall === null) return null;
            beacons = [0, 1].map((i) => world.findEntityByName(`HangarBeacon${i}`)).filter((e): e is Entity => e !== null);
            world.setEntitySelfActive(hall, false);
            sea = SEA.map((name) => world.findEntityByName(name)).filter((e): e is Entity => e !== null);
            for (const e of sea) world.setEntitySelfActive(e, false);
            moored = world.findEntityByName('AnchorageShip');
            mist = world.findEntityByName('AnchorageSpray');
            buoys = ANCHORAGE_SHAPE.buoys.flatMap(([x, z], i) => {
                const body = world.findEntityByName(`AnchorageBuoy${i}`);
                return body === null ? [] : [{ body, lamp: world.findEntityByName(`AnchorageBuoyLamp${i}`), x, z }];
            });
        }
        if (showroom.on && !open) set(false);
        else if (asked && showroom.on) set(false);
        else if (asked && open && (asked === 'dock' || sea.length === SEA.length)) set(true, asked);
        if (!showroom.on) return null;

        if (!made) making(dt);
        showroom.veil = made ? Math.max(0, showroom.veil - dt * 1.6) : 1;
        const { at: home, shots } = PLACES[showroom.place];
        const since = ship.time - showroom.since;
        const whole = shots.reduce((sum, shot) => sum + shot.seconds, 0);
        let left = since % whole, index = 0;
        while (left >= shots[index]!.seconds) { left -= shots[index]!.seconds; index++; }
        const shot = shots[index]!;
        Object.assign(showroom, { shot: index, name: shot.name, look: shot.look, into: left });
        if (showroom.place === 'dock') {
            // The mouth's beacons turn: one, then the other. In tenths, so a light is written a few times a second.
            const beat = Math.round(Math.max(0, Math.sin(ship.time * 2.6)) * 10) / 10;
            if (beat !== lit) {
                lit = beat;
                beacons.forEach((beacon, i) => world.update(beacon, Light, (l) => { l.intensity = 3 * (i === 0 ? beat : Math.round(Math.max(0, -Math.sin(ship.time * 2.6)) * 10) / 10); }));
            }
            showroom.beacon = beat;
        } else float(dt);
        const k = left / shot.seconds, eased = k * k * (3 - 2 * k);
        const eye = shot.from.map((c, i) => home[i]! + c + (shot.to[i]! - c) * eased) as unknown as [number, number, number];
        if (showroom.place === 'anchorage' && made) spray(dt, eye);
        return { eye, target: [home[0] + shot.at[0], home[1] + shot.at[1], home[2] + shot.at[2]], fov: shot.fov };
    };
}
