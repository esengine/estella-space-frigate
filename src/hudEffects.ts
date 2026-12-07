import {
    Assets, Canvas, CanvasEffect, Material, Name, Parent, Quality, ScaleMode, Time, UINode, UIPointerEvents, UIVisual, UIWorldAnchor,
    defineSystem, GetWorld, Res, spawnUIEntity,
} from 'esengine';
import type { App, Entity, QualityLevel, World } from 'esengine';
import { clamp } from './flight';
import { DESIGN } from './hudKit';
import { mining } from './hudMining';
import { graphics } from './hudSettings';
import { ship } from './shipState';
import { showroom } from './showroom';

const MATERIALS = {
    lens: 'assets/ui-effects/lens.esmaterial',
    marks: 'assets/ui-effects/marks.esmaterial',
    frost: 'assets/ui-effects/frost.esmaterial',
} as const;
const LAYERS = { marks: 1, display: 2, live: 3, show: 4 } as const;
// What on the glass changes every frame, by the name of the node that holds it: the scope (its sweep turns and its contacts
// drift), the contract's hint (it blinks) and what is shown of an event as it happens (hudFeedback). Where no lens is drawn over the glass these have a canvas of their own, so
// that the engine, which keeps a canvas it drew the frame before when nothing on it changed, keeps the two hundred labels
// and plates of the rest. Under the lens they stay on the glass, which is one picture there.
const LIVE = ['Scope', 'ContractLive', 'Feedback'] as const;
const FROSTED = ['Systems', 'WaypointCallout', 'TargetCard'] as const;
const LENS = { fringe: 0.0016, scan: 0.1, glow: 0.22, wake: 2.4 } as const;

interface Tier { lens: boolean; glow: boolean; marks: boolean; frosted: readonly (typeof FROSTED)[number][] }

const TIERS: Record<QualityLevel, Tier> = {
    high: { lens: true, glow: true, marks: true, frosted: FROSTED },
    medium: { lens: true, glow: false, marks: false, frosted: ['Systems'] },
    low: { lens: false, glow: false, marks: false, frosted: [] },
};

const effectOn = (world: World, canvas: Entity, material: number | null): void => {
    const has = world.has(canvas, CanvasEffect);
    if (material === null) {
        if (has) world.remove(canvas, CanvasEffect);
    } else if (!has || world.get(canvas, CanvasEffect).material !== material) {
        world.insert(canvas, CanvasEffect, { material });
    }
};

export function installHudEffects(app: App): void {
    const assets = app.getResource(Assets);
    let materials: { lens: number; marks: number; frost: number } | null = null;
    let marks: Entity | null = null;
    let sheet: Entity | null = null;
    let liveSheet: Entity | null = null, live: Entity | null = null;
    let since = 0;
    let covered = 0;
    const sent = new Map<string, number>();
    const plain = new Map<string, number>();
    const level = (): QualityLevel => app.getResource(Quality)?.report().level ?? 'high';
    Promise.all([assets.loadMaterial(MATERIALS.lens), assets.loadMaterial(MATERIALS.marks), assets.loadMaterial(MATERIALS.frost)]).then(
        ([lens, flat, frost]) => { materials = { lens: lens.handle, marks: flat.handle, frost: frost.handle }; },
        (err: unknown) => { console.error(`space-frigate HUD effects did not load: ${err instanceof Error ? err.message : String(err)}`); },
    );

    app.addSystem(defineSystem([GetWorld(), Res(Time)], (world, time) => {
        if (!materials) return;
        const display = world.findEntityByName('Hud'), root = world.findEntityByName('HudRoot');
        if (display === null || root === null) return;
        const { lens, frost } = materials;
        if (marks === null || sheet === null) {
            since = ship.time;
            world.update(display, Canvas, (c) => { c.layer = LAYERS.display; });
            sheet = spawnUIEntity({ world, node: { pointerEvents: UIPointerEvents.None } });
            world.insert(sheet, Name, { value: 'HudMarks' });
            world.insert(sheet, Canvas, { designResolution: { x: DESIGN.width, y: DESIGN.height }, scaleMode: ScaleMode.FixedHeight, layer: LAYERS.marks });
            marks = spawnUIEntity({ world, parent: sheet, node: { fill: true, pointerEvents: UIPointerEvents.None } });
            world.insert(marks, Name, { value: 'HudMarksRoot' });
            liveSheet = spawnUIEntity({ world, node: { pointerEvents: UIPointerEvents.None } });
            world.insert(liveSheet, Name, { value: 'HudLive' });
            world.insert(liveSheet, Canvas, { designResolution: { x: DESIGN.width, y: DESIGN.height }, scaleMode: ScaleMode.FixedHeight, layer: LAYERS.live });
            live = spawnUIEntity({ world, parent: liveSheet, node: { fill: true, pointerEvents: UIPointerEvents.None } });
            world.insert(live, Name, { value: 'HudLiveRoot' });
            // What is said of her in the dry dock, where the rest of the glass is put away (hud.ts builds it under this root).
            const showSheet = spawnUIEntity({ world, node: { pointerEvents: UIPointerEvents.None } });
            world.insert(showSheet, Name, { value: 'HudShow' });
            world.insert(showSheet, Canvas, { designResolution: { x: DESIGN.width, y: DESIGN.height }, scaleMode: ScaleMode.FixedHeight, layer: LAYERS.show });
            world.insert(spawnUIEntity({ world, parent: showSheet, node: { fill: true, pointerEvents: UIPointerEvents.None } }), Name, { value: 'HudShowRoot' });
        }
        for (const anchored of world.getEntitiesWithComponents([UIWorldAnchor, Parent])) {
            if (world.get(anchored, Parent).entity === root) world.setParent(anchored, marks);
        }
        covered = graphics.open || graphics.applying || showroom.on ? 1 : covered * (1 - Math.min(1, Math.min(time.delta, 0.05) * 8));
        // In the dry dock the whole glass is put away, the display with its marks.
        const glass = showroom.on ? 0 : 1;
        if (world.get(root, UINode).opacity !== glass) world.update(root, UINode, (n) => { n.opacity = glass; });
        const shown = Math.round((1 - covered) * 100) / 100;
        if (world.get(marks, UINode).opacity !== shown) world.update(marks, UINode, (n) => { n.opacity = shown; });
        const tier = TIERS[level()];
        if (live !== null) {
            if (world.get(live, UINode).opacity !== shown) world.update(live, UINode, (n) => { n.opacity = shown; });
            const home = tier.lens ? root : live;
            for (const name of LIVE) {
                const part = world.findEntityByName(name);
                if (part !== null && world.get(part, Parent).entity !== home) world.setParent(part, home);
            }
        }
        effectOn(world, display, tier.lens ? lens : null);
        effectOn(world, sheet, tier.marks ? materials.marks : null);
        for (const name of FROSTED) {
            const panel = world.findEntityByName(name);
            if (panel === null) continue;
            const now = world.get(panel, UIVisual).material;
            if (now !== frost && !plain.has(name)) plain.set(name, now);
            const want = tier.frosted.includes(name) ? frost : plain.get(name) ?? 0;
            if (now !== want) world.update(panel, UIVisual, (v) => { v.material = want; });
        }

        const waking = clamp(1 - (ship.time - since) / LENS.wake, 0, 1);
        const heat = clamp(mining.heat, 0, 1);
        const hot = mining.overheated ? 0.5 + 0.5 * Math.sin(ship.time * 31) : 0;
        const push = clamp(Math.abs(ship.wanted - ship.throttle) * 3, 0, 1);
        const set = (name: string, value: number): void => {
            const to = Math.round(value * 10000) / 10000;
            if (sent.get(name) === to) return;
            sent.set(name, to);
            Material.setUniform(lens, name, to);
        };
        set('u_fringe', LENS.fringe + 0.003 * heat * heat + 0.004 * hot + 0.0012 * push + 0.006 * waking * waking);
        set('u_scan', LENS.scan + 0.1 * heat + 0.18 * hot + 0.45 * waking * waking);
        set('u_glow', tier.glow ? LENS.glow + 0.25 * heat + 0.3 * hot : 0);
    }));
}
