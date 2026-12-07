import {
    Assets, Camera, Device, FillMethod, FillOrigin, Input, Query, ScreenOverlay, TextAlign, Transform, UIVisual, UIVisualType,
    defineSystem, GetWorld, Res, Time,
} from 'esengine';
import { loading as boot } from './loading';
import type { App, Entity, World } from 'esengine';
import { SHOTS, SHOT_SECONDS, clamp } from './flight';
import { METRES, followFlight, helm, helmOrders, setEngine, steady, stepHelm } from './helm';
import {
    ALERT, AMBER, Contact, DESIGN, EDGE, FONTS, HAZE, ICE, TEXTURES, createKit, ease, pad, reach, rgb, stamp,
    type Frame, type Log, type Rgba, type Rock, type Textures,
} from './hudKit';
import { CONTRACT, advise, contract, credit, deliver, renew, resultOf, titleOf } from './contract';
import { guns } from './gunnery';
import { buildGunnery } from './hudGunnery';
import { MINING, installMining, mining } from './hudMining';
import { buildHelm } from './hudHelm';
import { buildRefit } from './hudRefit';
import { berthSeen, installSector, pilotsSeen } from './hudSector';
import { director } from './director';
import { buildStation } from './hudStation';
import { flyOnline, online } from './online';
import { GRAMS, approach, inHand, tonnage } from './shared/sector';
import { FIT, refit, refitDue } from './refit';
import { buildSettings, graphics } from './hudSettings';
import { buildFeedback, feedback } from './hudFeedback';
import { buildScope } from './hudScope';
import { DOCK_LIGHT, SEA_LOOK, SEA_SHOTS, dockOpen, showroom } from './showroom';
import { wrecks } from './wrecks';
import { installHudEffects } from './hudEffects';
import { buildTargets } from './hudTargets';
import { JUMP } from './jump';
import { PLANET_WEATHER, fall } from './planetfall';
import { foes } from './raiders';
import { MAJOR_FROM, ROCKS, ship } from './shipState';
import { systemAt } from './worlds';

const GAUGE = { box: 320, sweep: 0.75, fullScale: 440, redline: 400, labels: 114, command: 106 };
const BAR_CELLS = 24;
const LOG_LINES = 4;
const BOOT_SECONDS = 2.6;

type Loaded = { textures: Textures; fonts: { regular: number; strong: number } };

const state = { ready: false, loadMs: 0, error: '', waypointClamped: true, selected: -1, current: -1, locked: false, booted: false, mining: mining, tuning: MINING, contract: contract, online: online, pilots: pilotsSeen, berthMark: berthSeen, director, stationShown: { credits: '', sell: '', canSell: false }, refit: refit, fit: FIT, feedback: feedback, wrecks: wrecks, showroom: showroom, dockLight: DOCK_LIGHT, seaLook: SEA_LOOK, seaShots: SEA_SHOTS, planetWeather: PLANET_WEATHER, refitSpots: {} as Record<string, { x: number; y: number }>, stationSpots: {} as Record<string, { x: number; y: number }>, helm: helm, guns: guns, foes: foes, ship: ship, fall: fall, kindAt: (index: number): number => systemAt(index).surface.kind, picks: [] as { index: number; x: number; y: number }[], spots: {} as Record<string, { x: number; y: number }> };

export function installHud(app: App): void {
    let loading: Promise<Loaded> | null = null;
    let loaded: Loaded | null = null;
    let update: ((dt: number, input: InputState) => void) | null = null;

    const majors: Entity[] = [];
    const contacts: Rock[] = [];
    app.addSystem(defineSystem([GetWorld(), Res(Time), Res(Input)], (world, time, input) => {
        if (world.findEntityByName('Camera') === null) return;
        const dt = Math.min(time.delta, 0.05);
        const keys = {
            ahead: input.isKeyDown('KeyW'), astern: input.isKeyDown('KeyS'), port: input.isKeyDown('KeyA') || input.isKeyDown('ArrowLeft'), starboard: input.isKeyDown('KeyD') || input.isKeyDown('ArrowRight'),
            climb: input.isKeyDown('KeyE') || input.isKeyDown('ArrowUp'), dive: input.isKeyDown('KeyQ') || input.isKeyDown('ArrowDown'), steady: input.isKeyDown('KeyX'), approach: input.isKeyDown('KeyV'), align: input.isKeyDown('KeyB'), level: input.isKeyDown('KeyZ'), planet: input.isKeyDown('KeyP'),
        };
        let moved;
        if (online.enabled) {
            // In a sector the server flies her: the helm gives its orders, and what is shown is this client's prediction of the server's flight.
            const flown = flyOnline(dt, helmOrders(keys, dt));
            ship.throttle = flown.shown.throttle;
            ship.speed = flown.shown.speed;
            moved = followFlight(flown.shown, flown.jets, flown.went, dt);
        } else moved = stepHelm(keys, dt);
        if (majors.length === 0) {
            for (let i = MAJOR_FROM; i < ROCKS; i++) { const e = world.findEntityByName(`Rock${i}`); if (e !== null) majors.push(e); }
        }
        for (const e of majors) world.update(e, Transform, (t) => { t.position = { x: t.position.x + moved.x, y: t.position.y + moved.y, z: t.position.z + moved.z }; });    }, { name: 'space-frigate:helm' }));
    app.addSystem(defineSystem([GetWorld(), Res(Time), Res(Input), Query(Transform, Contact)], (world, time, input, seen) => {
        if (update) {
            seen.forEach((_, t, c) => {
                const at = contacts[c.slot]?.at;
                if (at) { at.x = t.position.x; at.y = t.position.y; at.z = t.position.z; }
            });
            update(Math.min(time.delta, 0.05), input);
            return;
        }
        if (world.findEntityByName('Camera') === null || boot.cover) return;
        if (!loading) {
            const began = Date.now();
            (globalThis as { __spaceHud?: typeof state }).__spaceHud = state;
            loading = load(app);
            loading.then((got) => { loaded = got; state.loadMs = Date.now() - began; }, (err: unknown) => {
                state.error = err instanceof Error ? err.message : String(err);
                console.error(`space-frigate HUD did not load: ${state.error}`);
            });
        }
        if (loaded) {
            update = build(app, world, loaded, contacts);
            state.ready = true;
        }
    }, { name: 'space-frigate:hud' }));
}

type InputState = { isKeyDown(key: string): boolean; isMouseButtonDown(button: number): boolean };

async function load(app: App): Promise<Loaded> {
    const assets = app.getResource(Assets);
    const names = Object.keys(TEXTURES) as (keyof typeof TEXTURES)[];
    const textures = await Promise.all(names.map((name) => assets.loadTexture(TEXTURES[name])));
    const [regular, strong] = await Promise.all([assets.loadFont(FONTS.regular), assets.loadFont(FONTS.strong)]);
    return {
        textures: Object.fromEntries(names.map((name, i) => [name, textures[i]!.handle])) as Textures,
        fonts: { regular: regular.handle, strong: strong.handle },
    };
}

const RETICLE = 18;

function build(app: App, world: World, { textures, fonts }: Loaded, contacts: Rock[]): (dt: number, input: InputState) => void {
    const kit = createKit(world, textures, fonts);
    const { root, node, image, sliced, solid, label, centred, pivot, tilt, lift, glow, say, ink, fill, fade, place } = kit;
    app.getResource(ScreenOverlay).perspective = 1500;
    installHudEffects(app);

    image(root, 'ScrimTop', { left: 0, right: 0, top: 0, height: 170 }, textures.scrimTop);
    const touched = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const reticle = node(root, 'Reticle', { left: 0, top: 0, width: RETICLE, height: RETICLE });
    solid(reticle, 'ReticleAcross', { left: 0, top: RETICLE / 2 - 1, width: RETICLE, height: 2 }, rgb(ICE, 0.9));
    solid(reticle, 'ReticleDown', { left: RETICLE / 2 - 1, top: 0, width: 2, height: RETICLE }, rgb(ICE, 0.9));
    fade(reticle, 0);
    image(root, 'ShadeIdentity', { left: -120, top: -70, width: 680, height: 320 }, textures.shade);
    image(root, 'ShadeView', { right: -120, top: -70, width: 560, height: 270 }, textures.shade);
    image(root, 'ScrimBottom', { left: 0, right: 0, bottom: 0, height: 300 }, textures.scrimBottom);

    const identityAt = pivot(root, 'IdentityPivot', { left: EDGE + 222, top: 34 + 84 });
    const identity = node(identityAt, 'Identity', { left: -210, top: -80, width: 420, height: 64 });
    const identityBar = solid(identity, 'IdentityBar', { left: 0, top: 3, width: 3, height: 40 }, rgb(ICE, 0.9));
    label(identity, 'ShipName', { left: 16, top: 0, width: 400, height: 24 }, { size: 19, color: rgb(ICE), spacing: 4.2, content: 'ESV HALCYON' });
    label(identity, 'ShipClass', { left: 16, top: 27, width: 400, height: 16 }, { size: 11, color: rgb(HAZE, 0.9), spacing: 1.8, content: 'MERIDIAN CLASS FRIGATE', strong: false });
    const clock = label(identity, 'MissionClock', { left: 16, top: 48, width: 400, height: 16 }, { size: 11, color: rgb(HAZE, 0.9), spacing: 1.8, strong: false });
    const helmLine = label(identity, 'HelmLine', { left: 16, top: 67, width: 400, height: 16 }, { size: 11, color: rgb(HAZE, 0.9), spacing: 1.8, strong: false });

    const viewAt = pivot(root, 'ViewPivot', { right: EDGE + 150, top: 34 + 32 });
    const view = node(viewAt, 'View', { left: -150, top: -32, width: 300, height: 64 });
    const viewTitle = label(view, 'ViewTitle', { right: 0, top: 0, width: 300, height: 24 }, { size: 19, color: rgb(ICE), spacing: 4.2, align: TextAlign.Right });
    const pips: Entity[] = [];
    for (let i = 0; i < SHOTS.length; i++) {
        pips.push(node(view, `ViewPip${i + 1}`, { right: (SHOTS.length - 1 - i) * 23 + 4, top: 33, width: 20, height: 6 }, { visualType: UIVisualType.Image, texture: textures.pip, color: rgb(ICE, 0.2) }));
    }
    const holdTitle = label(view, 'HoldTitle', { right: 0, top: 84, width: 300, height: 14 }, { size: 10, color: rgb(HAZE), spacing: 2.6, align: TextAlign.Right, content: 'ORE HOLD' });
    const holdValue = label(view, 'HoldValue', { right: 0, top: 100, width: 300, height: 22 }, { size: 17, color: rgb(ICE), spacing: 0.8, align: TextAlign.Right });
    const holdTrack = image(view, 'HoldTrack', { right: 0, top: 128, width: 168, height: 6 }, textures.barTrack, rgb(ICE));
    const holdBar = node(view, 'HoldBar', { right: 0, top: 128, width: 168, height: 6 }, { visualType: UIVisualType.Filled, texture: textures.barFill, color: rgb(ICE), fillMethod: FillMethod.Horizontal, fillOrigin: FillOrigin.Left, fillAmount: 0 });
    const holdNote = label(view, 'HoldNote', { right: 0, top: 140, width: 300, height: 14 }, { size: 10, color: rgb(HAZE), spacing: 1.8, align: TextAlign.Right, strong: false });
    const viewMode = label(view, 'ViewMode', { right: 0, top: 48, width: 300, height: 16 }, { size: 11, color: rgb(HAZE, 0.9), spacing: 1.8, align: TextAlign.Right, strong: false });

    const systemsAt = pivot(root, 'SystemsPivot', { left: EDGE + 184, bottom: EDGE + 102 });
    const systems = sliced(systemsAt, 'Systems', { left: -174, top: -95, width: 348, height: 190 }, textures.plate, 26);
    label(systems, 'SystemsTitle', { left: 20, top: 14, width: 200, height: 16 }, { size: 11, color: rgb(ICE, 0.95), spacing: 2.6, content: 'SHIP SYSTEMS' });
    const systemsState = label(systems, 'SystemsState', { right: 34, top: 14, width: 160, height: 16 }, { size: 11, color: rgb(HAZE), spacing: 1.8, align: TextAlign.Right });
    node(systems, 'SystemsScan', { left: 3, top: 3, width: 342, height: 184 }, { visualType: UIVisualType.Tiled, texture: textures.scan, tileSize: { x: 4, y: 3 }, color: rgb(ICE) });
    solid(systems, 'SystemsRule', { left: 20, right: 20, top: 38, height: 1 }, rgb(ICE, 0.16));
    const ROWS = ['SHIELD', 'HULL', 'CAPACITOR', 'EMITTER'] as const;
    const rows = ROWS.map((title, i) => {
        const top = 52 + i * 32;
        label(systems, `${title}Label`, { left: 20, top, width: 100, height: 18 }, { size: 11, color: rgb(HAZE), spacing: 1.8, content: title, strong: false });
        image(systems, `${title}Track`, { left: 122, top: top + 5, width: 160, height: 8 }, textures.barTrack, rgb(ICE));
        const bar = node(systems, `${title}Bar`, { left: 122, top: top + 5, width: 160, height: 8 }, {
            visualType: UIVisualType.Filled, texture: textures.barFill, color: rgb(ICE), fillMethod: FillMethod.Horizontal, fillOrigin: FillOrigin.Left, fillAmount: 0,
        });
        const value = lift(label(systems, `${title}Value`, { right: 18, top, width: 60, height: 18 }, { size: 13, color: rgb(ICE), align: TextAlign.Right, spacing: 0.4 }), 10);
        lift(bar, 6);
        return { bar, value };
    });

    const gaugeAt = pivot(root, 'GaugePivot', { right: EDGE + 10 + GAUGE.box / 2, bottom: EDGE - 4 + GAUGE.box / 2 });
    const gauge = node(gaugeAt, 'Gauge', { left: -GAUGE.box / 2, top: -GAUGE.box / 2, width: GAUGE.box, height: GAUGE.box });
    const whole = { left: 0, top: 0, width: GAUGE.box, height: GAUGE.box };
    image(gauge, 'GaugeDial', whole, textures.dial);
    const ring = (name: string, texture: number): Entity => node(gauge, name, whole, {
        visualType: UIVisualType.Filled, texture, fillMethod: FillMethod.Radial360, fillOrigin: FillOrigin.Bottom, fillAmount: 0,
    });
    const commandRing = lift(ring('GaugeCommand', textures.command), 8);
    const driveRing = lift(ring('GaugeDrive', textures.drive), 8);
    const hotRing = lift(ring('GaugeSpeedHot', textures.speedHot), 16);
    const speedRing = lift(ring('GaugeSpeed', textures.speed), 16);
    const speedGlow = lift(glow(ring('GaugeSpeedGlow', textures.speed)), 16);
    const half = GAUGE.box / 2;
    const around = (t: number, radius: number): { x: number; y: number } => {
        const phi = (0.25 + GAUGE.sweep * t) * Math.PI * 2;
        return { x: half + Math.cos(phi) * radius, y: half + Math.sin(phi) * radius };
    };
    for (let v = 0; v <= GAUGE.fullScale; v += 100) {
        const at = around(v / GAUGE.fullScale, GAUGE.labels);
        label(gauge, `GaugeMark${v}`, { left: at.x - 12, top: at.y - 8, width: 24, height: 16 }, {
            size: 10, color: rgb(v >= GAUGE.redline ? AMBER : HAZE, 0.95), align: TextAlign.Center, content: String(v / 100), spacing: 0.5,
        });
    }
    const commandPip = image(gauge, 'GaugeCommandPip', { left: 0, top: 0, width: 16, height: 16 }, textures.dot, rgb(AMBER));
    label(gauge, 'GaugeTitle', { left: half - 70, top: half - 52, width: 140, height: 14 }, { size: 10, color: rgb(HAZE), spacing: 3, align: TextAlign.Center, content: 'VELOCITY' });
    const fringes = [[-1.6, 0xff4a3a], [1.6, 0x39c8ff]].map(([shift, hue]) => [0, 1, 2].map((i) => lift(label(gauge, `GaugeFringe${i}${hue}`, { left: half - 57 + i * 38 + shift!, top: half - 34, width: 38, height: 60 }, { size: 56, color: rgb(hue!, 0.34), align: TextAlign.Center }), 26)));
    const digits = [0, 1, 2].map((i) => lift(label(gauge, `GaugeDigit${i}`, { left: half - 57 + i * 38, top: half - 34, width: 38, height: 60 }, { size: 56, color: rgb(ICE), align: TextAlign.Center }), 34));
    label(gauge, 'GaugeUnit', { left: half - 70, top: half + 28, width: 140, height: 14 }, { size: 10, color: rgb(HAZE), spacing: 3, align: TextAlign.Center, content: 'M / S' });
    const tag = lift(node(gauge, 'GaugeThrottle', { left: half + 22, top: half + 62, width: 140, height: 64 }), 22);
    solid(tag, 'ThrottleRule', { left: 0, top: 0, width: 132, height: 1 }, rgb(ICE, 0.28));
    solid(tag, 'ThrottleTick', { left: 0, top: 0, width: 1, height: 7 }, rgb(ICE, 0.5));
    label(tag, 'ThrottleLabel', { left: 10, top: 9, width: 60, height: 14 }, { size: 10, color: rgb(HAZE), spacing: 2.4, content: 'THRUST' });
    const throttleValue = label(tag, 'ThrottleValue', { left: 8, top: 24, width: 80, height: 30 }, { size: 26, color: rgb(ICE), spacing: 0.5 });
    const commandLabel = label(tag, 'CommandLabel', { left: 76, top: 9, width: 56, height: 14 }, { size: 10, color: rgb(AMBER), spacing: 2.4, content: 'SET', align: TextAlign.Right });
    const commandValue = label(tag, 'CommandValue', { left: 76, top: 30, width: 56, height: 20 }, { size: 15, color: rgb(AMBER), align: TextAlign.Right, spacing: 0.5 });

    const logLines = Array.from({ length: LOG_LINES }, (_, i) => label(identityAt, `Log${i}`, { left: -194, top: 28 + i * 17, width: 420, height: 14 }, { size: 10, color: rgb(HAZE), spacing: 1.6, strong: false }));
    const entries: { text: string; tone: number; at: number }[] = [];
    const log: Log = {
        say(text, tone = HAZE) {
            if (entries.length > 0 && entries[entries.length - 1]!.text === text) return;
            entries.push({ text, tone, at: ship.time });
            if (entries.length > LOG_LINES) entries.shift();
        },
    };

    const rocks: Rock[] = [];
    for (let i = 0; i < ROCKS; i++) {
        const entity = world.findEntityByName(`Rock${i}`);
        if (entity !== null) rocks.push({ entity, index: i, big: i >= MAJOR_FROM, at: { ...world.get(entity, Transform).position } });
    }
    for (let i = 0; ; i++) {
        const entity = world.findEntityByName(`Raider${i}`);
        if (entity === null) break;
        rocks.push({ entity, index: ROCKS + i, big: true, foe: i, at: { ...world.get(entity, Transform).position } });
    }
    rocks.forEach((rock, slot) => world.insert(rock.entity, Contact, { slot }));
    contacts.push(...rocks);
    const camera = world.findEntityByName('Camera');
    const targets = buildTargets(kit, rocks, log);
    const mine = installMining(app, world, rocks, targets.probe, log);
    const scope = buildScope(kit, rocks, targets.probe);
    const react = buildFeedback(kit, rocks, targets.probe);
    // The way into the dry dock, under the settings: a key and a button, since a phone has no keys.
    const DOCKING = { w: 104, h: 24, right: 218, top: 68 };
    const dockCap = sliced(root, 'DockOpen', { left: 0, top: DOCKING.top, width: DOCKING.w, height: DOCKING.h }, textures.keycap, 9, rgb(ICE, 0.55));
    const dockText = label(dockCap, 'DockOpenText', { left: 0, top: 0, width: DOCKING.w, height: DOCKING.h - 2 }, { size: 10, color: rgb(HAZE), align: TextAlign.Center, spacing: 1.4, content: 'Y  DRY DOCK' });
    // And the way to the sea anchorage, under it.
    const seaCap = sliced(root, 'SeaOpen', { left: 0, top: DOCKING.top + DOCKING.h + 6, width: DOCKING.w, height: DOCKING.h }, textures.keycap, 9, rgb(ICE, 0.55));
    const seaText = label(seaCap, 'SeaOpenText', { left: 0, top: 0, width: DOCKING.w, height: DOCKING.h - 2 }, { size: 10, color: rgb(HAZE), align: TextAlign.Center, spacing: 1.4, content: 'I  ANCHORAGE' });
    let caption: { veil: Entity; title: Entity; look: Entity; note: Entity; back: Entity; backText: Entity } | null = null;
    const desk = buildHelm(kit, targets.probe);
    const settings = buildSettings(app, kit);
    const battery = buildGunnery(kit, log, targets.probe);
    const yard = buildRefit(kit, log);
    const sector = installSector(kit, rocks);
    const dock = buildStation(kit, log);
    const transit = centred(node(root, 'Transit', { left: 0, top: 0, width: 560, height: 64 }), 560, 64);
    const transitNote = label(transit, 'TransitNote', { left: 0, top: 0, width: 560, height: 16 }, { size: 11, color: rgb(AMBER), spacing: 6, align: TextAlign.Center });
    const transitName = label(transit, 'TransitName', { left: 0, top: 22, width: 560, height: 36 }, { size: 30, color: rgb(ICE), spacing: 8, align: TextAlign.Center });
    const JOB = { w: 480, h: 134, top: 26, bar: 440 };
    const job = sliced(root, 'Contract', { left: 0, top: JOB.top, width: JOB.w, height: JOB.h }, textures.plate, 26);
    const jobTitle = label(job, 'ContractTitle', { left: 20, top: 12, width: 240, height: 14 }, { size: 10, color: rgb(AMBER), spacing: 2.6, content: 'CONTRACT' });
    const jobState = label(job, 'ContractState', { right: 20, top: 12, width: 220, height: 14 }, { size: 10, color: rgb(HAZE), spacing: 2.2, align: TextAlign.Right });
    const jobGoal = label(job, 'ContractGoal', { left: 20, top: 30, width: JOB.bar, height: 20 }, { size: 14, color: rgb(ICE), spacing: 1.2, content: '' });
    const jobHold = label(job, 'ContractHold', { left: 20, top: 55, width: 200, height: 16 }, { size: 11, color: rgb(HAZE), spacing: 1.6 });
    const jobDelivered = label(job, 'ContractDelivered', { right: 20, top: 55, width: 240, height: 16 }, { size: 11, color: rgb(HAZE), spacing: 1.6, align: TextAlign.Right });
    image(job, 'ContractTrack', { left: 20, top: 76, width: JOB.bar, height: 6 }, textures.barTrack, rgb(ICE));
    const jobBar = (name: string): Entity => node(job, name, { left: 20, top: 76, width: JOB.bar, height: 6 }, { visualType: UIVisualType.Filled, texture: textures.barFill, color: rgb(ICE), fillMethod: FillMethod.Horizontal, fillOrigin: FillOrigin.Left, fillAmount: 0 });
    const jobAboard = jobBar('ContractAboard'), jobDone = jobBar('ContractDone');
    solid(job, 'ContractRule', { left: 20, right: 20, top: 91, height: 1 }, rgb(ICE, 0.16));
    // The hint blinks, so it is not the plate's child but lies over it in a node of the plate's own box (hudEffects' LIVE).
    const jobLive = node(root, 'ContractLive', { left: 0, top: JOB.top, width: JOB.w, height: JOB.h });
    const jobHint = label(jobLive, 'ContractHint', { left: 10, top: 99, width: JOB.w - 20, height: 24 }, { size: 15, color: rgb(AMBER), spacing: 1, align: TextAlign.Center });
    const notice = centred(node(root, 'Notice', { left: 0, top: 0, width: 760, height: 64 }), 760, 64);
    image(notice, 'NoticeShade', { left: -60, top: -70, width: 880, height: 204 }, textures.shade);
    const noticeNote = label(notice, 'NoticeNote', { left: 0, top: 0, width: 760, height: 16 }, { size: 11, color: rgb(AMBER), spacing: 6, align: TextAlign.Center });
    const noticeName = label(notice, 'NoticeName', { left: 0, top: 22, width: 760, height: 36 }, { size: 28, color: rgb(ICE), spacing: 5, align: TextAlign.Center });
    let briefed = -1, stage = contract.stage, kills = foes.kills, made = contract.delivered, madeAt = -10;
    let jumps = ship.jumps, landed = true, impacts = ship.impacts, breaches = ship.breaches, mended = ship.hull, stung = foes.stung, stungAt = -10;
    const press = { down: false, at: 0, left: 0, top: 0, travel: 0 };
    const groups: readonly (readonly [Entity, number, number])[] = [[identity, 0, 1], [view, 0.15, 1], [systems, 0.35, 1], [gauge, 0.5, 1], [desk.root, 0.9, 1]];
    const leans: readonly (readonly [Entity, number, number])[] = [[identityAt, 0.1, 0.26], [viewAt, 0.1, -0.26], [systemsAt, -0.12, 0.3], [gaugeAt, -0.12, -0.3]];
    const sway = { x: 0, y: 0, yaw: 0, pitch: 0, primed: false };

    const began = ship.time;
    let full = false, hot = false, combat = 0, staging = 0;

    return (dt, input) => {
        const screen = app.getResource(ScreenOverlay);
        const across = screen.vpH > 0 ? (DESIGN.height * screen.vpW) / screen.vpH : DESIGN.width;
        const eye = camera === null ? null : world.get(camera, Transform), glass = camera === null ? null : world.get(camera, Camera);
        if (eye) {
            const q = eye.worldRotation;
            const fx = -2 * (q.x * q.z + q.w * q.y), fy = 2 * (q.y * q.z - q.w * q.x) * -1, fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
            const yaw = Math.atan2(fx, fz), pitch = Math.asin(clamp(fy, -1, 1));
            let turned = yaw - sway.yaw;
            turned -= Math.round(turned / (Math.PI * 2)) * Math.PI * 2;
            const rate = sway.primed && dt > 0 ? { x: (pitch - sway.pitch) / dt, y: turned / dt } : { x: 0, y: 0 };
            sway.x += (clamp(rate.x * 0.16, -0.09, 0.09) - sway.x) * Math.min(1, dt * 4);
            sway.y += (clamp(rate.y * 0.16, -0.12, 0.12) - sway.y) * Math.min(1, dt * 4);
            sway.yaw = yaw; sway.pitch = pitch; sway.primed = true;
        }
        const surge = clamp((ship.wanted - ship.throttle) * 0.12, -0.05, 0.05);
        for (const [group, x, y] of leans) tilt(group, x + sway.x + surge, y + sway.y);
        const looking = Device.state().pointerLocked;
        const pointer = looking ? { left: across / 2, top: DESIGN.height / 2 } : { left: screen.pointerX + across / 2, top: DESIGN.height / 2 - screen.pointerY };
        place(reticle, across / 2 - RETICLE / 2, DESIGN.height / 2 - RETICLE / 2);
        fade(reticle, looking ? 0.8 : 0);
        const pressing = input.isMouseButtonDown(0);
        let click: Frame['click'] = null;
        if (pressing && !press.down) { press.at = ship.time; press.left = pointer.left; press.top = pointer.top; press.travel = 0; }
        if (pressing) press.travel = Math.max(press.travel, Math.hypot(pointer.left - press.left, pointer.top - press.top));
        if (!pressing && press.down && press.travel < 6 && ship.time - press.at < 0.4) click = { left: press.left, top: press.top };
        press.down = pressing;
        const frame: Frame = {
            dt, sway: { x: sway.x + surge, y: sway.y }, time: ship.time, across,
            lens: eye && glass ? { position: eye.worldPosition, rotation: eye.worldRotation, perspective: true, fov: glass.fov, orthoSize: glass.orthoSize, near: glass.nearPlane } : null,
            pointer, click,
            held: (key) => input.isKeyDown(key),
            pressing,
        };
        const age = ship.time - began;
        combat += ((guns.view ? 1 : 0) - combat) * Math.min(1, dt * 8);
        staging += ((director.on ? 1 : 0) - staging) * Math.min(1, dt * 5);
        for (const e of [holdTitle, holdValue, holdTrack, holdBar, holdNote]) fade(e, 1 - combat);
        ink(identityBar, guns.view ? rgb(AMBER) : rgb(ICE, 0.9), UIVisual);
        const boot = clamp(age / BOOT_SECONDS, 0, 1);
        for (const [group, from, most] of groups) {
            const up = (age - from) / 0.6;
            // In the station's hands there is nothing to fight or steer: the fighting and steering glass is put away, and what says
            // where she is, what is being done with her, the link and the way back to her own view stays.
            const put = group === systems || group === gauge || group === desk.root ? 1 - staging : 1;
            fade(group, most * ease(up) * (up > 0 && up < 1.4 && Math.sin(age * 71 + from * 9) > 0.55 ? 0.45 : 1) * (group === systems ? 1 - combat : 1) * put);
        }
        if (boot >= 1 && !state.booted) { state.booted = true; log.say('HELM DISPLAY ONLINE'); }
        const test = clamp((age - 0.6) / 1.6, 0, 1), sweep = Math.sin(Math.PI * test), settle = test * test * (3 - 2 * test);
        const shown = (actual: number): number => sweep * (1 - settle) + actual * settle;

        const world_ = ship.away ? `${fall.body}   ALT ${reach(Math.max(fall.altitude, 0))}` : Number.isFinite(fall.altitude) ? `${fall.body} ${reach(Math.max(fall.altitude, 0))}` : `${systemAt(ship.system).name} SYSTEM`;
        say(clock, `${world_}   T+ ${stamp(ship.time)}`);
        if (fall.note) { log.say(fall.note, AMBER); fall.note = ''; }
        const bearing = ((Math.round((-helm.yaw * 180) / Math.PI) % 360) + 360) % 360, climb = Math.round((helm.pitch * 180) / Math.PI);
        const lean = Math.round((helm.lean * 180) / Math.PI);
        say(helmLine, `${helm.mode === 'manual' ? 'HELM MANUAL' : helm.mode === 'align' ? (online.enabled ? 'STEERING FOR STATION' : 'ALIGNING TO GATE') : helm.mode === 'level' ? 'COMING LEVEL' : helm.mode === 'planet' ? 'PLANET APPROACH' : 'CLOSING ON TARGET'}   HDG ${pad(bearing, 3)}   ELV ${climb < 0 ? '-' : '+'}${pad(Math.abs(climb), 2)}   ROLL ${lean < 0 ? '-' : '+'}${pad(Math.abs(lean), 3)}`);
        ink(helmLine, helm.mode === 'manual' ? rgb(HAZE, 0.9) : rgb(AMBER));
        if (helm.arrived) {
            log.say(mining.hold > 0 ? `DELIVERED ${mining.hold.toFixed(1)} T   NAV ${pad(helm.leg, 2)} ${helm.gateName}` : `GATE REACHED   NAV ${pad(helm.leg, 2)} ${helm.gateName}`, AMBER);
            mining.delivered = Math.round((mining.delivered + mining.hold) * 10) / 10;
            if (deliver(mining.hold, ship.time)) log.say(`CONTRACT COMPLETE   ${resultOf(contract)}`, AMBER);
            else if (mining.hold > 0 && !contract.done && contract.kind === 'ore') log.say(`CONTRACT   ${(contract.goal - contract.delivered).toFixed(1)} T STILL TO DELIVER`, AMBER);
            mining.hold = 0;
        }
        if (foes.kills !== kills) {
            if (!online.enabled && credit(foes.kills - kills, ship.time)) log.say(`CONTRACT COMPLETE   ${resultOf(contract)}`, AMBER);
            kills = foes.kills;
        }
        // The next contract is hers once the refit this one earned is fitted and its notice has had its time on the glass.
        if (!online.enabled && contract.done && !refitDue(contract.completions) && ship.time - Math.max(refit.installedAt, contract.doneAt) >= CONTRACT.banner) {
            const terms = renew(ship.time);
            if (terms) log.say(`CONTRACT ${pad(contract.number, 2)} ACCEPTED   ${titleOf(terms)}`, AMBER);
        }

        const bound = systemAt(ship.bound);
        if (ship.jumps !== jumps) {
            jumps = ship.jumps;
            landed = false;
            log.say(`GATE TRANSIT   BOUND FOR ${bound.name}`, AMBER);
        }
        if (!landed && ship.jump < 0) {
            landed = true;
            log.say(`ARRIVED   ${bound.name} SYSTEM   ${bound.body} IN SIGHT`, AMBER);
        }
        place(transit, across / 2, 210);
        fade(transit, ship.jump < 0 ? 0 : clamp(ship.jump * 3, 0, 1) * clamp((JUMP.seconds - ship.jump) * 1.6, 0, 1));
        say(transitNote, ship.system === ship.bound ? 'ARRIVED' : 'GATE TRANSIT');
        say(transitName, `${bound.name} SYSTEM`);

        if (director.on) {
            // The harbour has the camera: said so, with the way to take the view back.
            ink(viewTitle, rgb(ICE));
            say(viewTitle, 'HARBOUR VIEW');
            say(viewMode, 'DRAG TO LOOK FREELY');
            ink(viewMode, rgb(AMBER));
        } else if (guns.view) {
            say(viewTitle, 'COMBAT');
            ink(viewTitle, rgb(AMBER));
            say(viewMode, guns.ready > 0 ? `${guns.ready} READY TO FIRE` : 'GUNS TRAINING');
            ink(viewMode, rgb(AMBER));
        } else if (ship.tour) {
            ink(viewTitle, rgb(ICE));
            say(viewTitle, `VIEW ${ship.shot + 1} / ${SHOTS.length}`);
            say(viewMode, 'AUTO TOUR');
            ink(viewMode, rgb(HAZE, 0.9));
        } else {
            ink(viewTitle, rgb(ICE));
            say(viewTitle, 'FREE VIEW');
            say(viewMode, 'MANUAL ORBIT');
            ink(viewMode, rgb(AMBER));
        }
        const within = (ship.time % SHOT_SECONDS) / SHOT_SECONDS;
        pips.forEach((pip, i) => {
            const here = ship.tour && i === ship.shot;
            ink(pip, rgb(ICE, (here ? 0.55 + 0.45 * (1 - within) : ship.tour ? 0.2 : 0.1) * (1 - combat)), UIVisual);
        });

        if (foes.note) { log.say(foes.note, ALERT); foes.note = ''; }
        if (foes.stung !== stung && ship.time - stungAt > 1.5) {
            stungAt = ship.time;
            log.say(`UNDER FIRE   ${ship.shield > 0 ? `SHIELD ${Math.round(ship.shield * 100)} %` : `HULL ${Math.round(ship.hull * 100)} %`}`, ALERT);
        }
        stung = foes.stung;
        if (ship.impacts !== impacts) {
            impacts = ship.impacts;
            const blow = ship.blow!;
            log.say(`COLLISION  ROCK ${pad(blow.rock + 1, 2)}  ${Math.round(blow.closing * METRES)} M/S   ${ship.shield > 0 ? `SHIELD ${Math.round(ship.shield * 100)} %` : `HULL ${Math.round(ship.hull * 100)} %`}`, AMBER);
            if (blow.shielded && ship.shield <= 0) log.say('SHIELD DOWN', ALERT);
        }
        if (ship.breaches !== breaches) { breaches = ship.breaches; log.say('HULL BREACHED   DRIVES OFFLINE FOR REPAIRS', ALERT); }
        if (helm.arrived && mended < 1) log.say('HULL REPAIRED AT THE GATE', AMBER);
        mended = ship.hull;
        const breached = ship.hull <= 0, bare = ship.shield <= 0, holed = ship.hull < 0.999;
        const fight = foes.list.some((foe) => foe.alive);
        say(systemsState, breached ? 'DRIVES OFFLINE' : bare ? 'SHIELD DOWN' : holed ? 'HULL DAMAGE' : fight ? 'HOSTILES' : mining.firing ? 'MINING' : 'NOMINAL');
        ink(systemsState, breached || bare || fight ? rgb(ALERT) : holed || mining.firing ? rgb(AMBER) : rgb(HAZE));
        const readings: readonly (readonly [number, string, Rgba])[] = [
            [ship.shield, `${Math.round(ship.shield * 100)} %`, ship.shield < 0.25 ? rgb(ALERT) : ship.shield < 0.6 ? rgb(AMBER) : rgb(ICE)],
            [ship.hull, `${Math.round(ship.hull * 100)} %`, ship.hull < 0.35 ? rgb(ALERT) : ship.hull < 0.999 ? rgb(AMBER) : rgb(ICE)],
            [mining.capacitor, `${Math.round(mining.capacitor * 100)} %`, mining.capacitor < 0.2 ? rgb(ALERT) : mining.capacitor < 0.45 ? rgb(AMBER) : rgb(ICE)],
            [mining.heat, `${Math.round(mining.heat * 100)} %`, mining.overheated ? rgb(ALERT) : mining.heat > 0.6 ? rgb(AMBER) : rgb(ICE)],
        ];
        readings.forEach(([amount, text, color], i) => {
            fill(rows[i]!.bar, Math.round(amount * BAR_CELLS) / BAR_CELLS);
            ink(rows[i]!.bar, color, UIVisual);
            say(rows[i]!.value, text);
            ink(rows[i]!.value, color);
        });

        const speed = shown(ship.speed / GAUGE.fullScale) * GAUGE.fullScale;
        const pace = clamp(speed / GAUGE.fullScale, 0, 1);
        const fast = speed >= GAUGE.redline;
        fill(hotRing, pace * GAUGE.sweep);
        fill(speedRing, Math.min(pace, GAUGE.redline / GAUGE.fullScale) * GAUGE.sweep);
        fill(speedGlow, Math.min(pace, GAUGE.redline / GAUGE.fullScale) * GAUGE.sweep);
        // In steps of a fiftieth: written every frame it had the whole glass drawn again every frame for a glow's slow breath.
        ink(speedGlow, rgb(0x9fdcff, Math.round((0.3 + 0.08 * Math.sin(ship.time * 3.1)) * 50) / 50), UIVisual);
        fill(driveRing, shown(ship.throttle) * GAUGE.sweep);
        fill(commandRing, shown(ship.wanted) * GAUGE.sweep);
        const pipAt = around(shown(ship.wanted), GAUGE.command);
        place(commandPip, pipAt.x - 8, pipAt.y - 8);
        const figures = pad(speed, 3);
        const lead = figures.length - String(Math.round(speed)).length;
        digits.forEach((digit, i) => {
            say(digit, figures[i]!);
            ink(digit, i < lead ? rgb(ICE, 0.2) : fast ? rgb(AMBER) : rgb(ICE));
            for (const fringe of fringes) { say(fringe[i]!, i < lead ? '' : figures[i]!); }
        });
        say(throttleValue, `${pad(ship.throttle * 100, 3)}`);
        const changing = Math.abs(ship.wanted - ship.throttle) > 0.012;
        say(commandValue, `${pad(ship.wanted * 100, 3)}`);
        fade(commandLabel, changing ? 1 : 0.45);
        fade(commandValue, changing ? 1 : 0.45);
        fade(commandPip, changing ? 0.7 + 0.3 * Math.sin(ship.time * 9) : 1);


        if (ship.throttle > 0.985 && !full) log.say('DRIVE AT FULL BURN', AMBER);
        full = ship.throttle > 0.97;
        if (fast && !hot) log.say('VELOCITY PAST 400 M/S', AMBER);
        hot = fast;

        settings(frame);
        yard.update(frame);
        dock.update(frame);
        desk.update(frame);
        battery(frame);
        sector(frame);
        targets.update(frame);
        if (frame.click && !looking && !touched && Device.capabilities().pointerLock) void Device.pointerLock(true);
        mine(frame);
        scope(frame);
        react(frame);
        {
            const open = dockOpen(online.enabled), left = across - DOCKING.right;
            for (const [cap, text, top, where] of [[dockCap, dockText, DOCKING.top, 'dock'], [seaCap, seaText, DOCKING.top + DOCKING.h + 6, 'anchorage']] as const) {
                const over = open && !showroom.on && frame.pointer.left >= left && frame.pointer.left <= left + DOCKING.w && frame.pointer.top >= top && frame.pointer.top <= top + DOCKING.h;
                place(cap, left, top);
                fade(cap, open ? 1 : 0.3);
                ink(cap, rgb(ICE, over ? 0.95 : 0.55), UIVisual);
                ink(text, over ? rgb(ICE) : rgb(HAZE));
                if (over && frame.click) { showroom.asked = where; frame.click = null; }
            }
            // What is said of her there, on a canvas of its own (hudEffects): which of the engine's work the view is of.
            const showRoot = caption === null ? world.findEntityByName('HudShowRoot') : null;
            if (showRoot !== null) {
                const back = sliced(showRoot, 'DockBack', { left: 0, top: 820, width: 220, height: 30 }, textures.keycap, 9, rgb(AMBER, 0.8));
                caption = {
                    // Drawn first, so under what is written: the picture is covered while a place is being made.
                    veil: solid(showRoot, 'DockVeil', { left: 0, right: 0, top: 0, bottom: 0 }, rgb(0x04070b)),
                    title: label(showRoot, 'DockTitle', { left: 60, top: 56, width: 900, height: 34 }, { size: 28, color: rgb(ICE), spacing: 5 }),
                    look: label(showRoot, 'DockLook', { left: 60, top: 96, width: 1100, height: 18 }, { size: 12, color: rgb(AMBER), spacing: 2.4 }),
                    note: label(showRoot, 'DockNote', { left: 60, top: 122, width: 1100, height: 16 }, { size: 10, color: rgb(HAZE), spacing: 1.8, strong: false }),
                    back, backText: label(back, 'DockBackText', { left: 0, top: 0, width: 220, height: 28 }, { size: 12, color: rgb(AMBER), align: TextAlign.Center, spacing: 1.8, content: 'BACK TO THE HELM' }),
                };
                for (const part of [caption.veil, caption.title, caption.look, caption.note, caption.back]) fade(part, 0);
            }
            if (caption) {
                const backLeft = across / 2 - 110;
                for (const part of [caption.title, caption.look, caption.note, caption.back]) fade(part, showroom.on ? 1 : 0);
                fade(caption.veil, showroom.on ? showroom.veil : 0);
                if (showroom.on) {
                    say(caption.title, showroom.name);
                    say(caption.look, showroom.look);
                    say(caption.note, graphics.level === 'low' && showroom.place === 'dock' ? 'DRY DOCK   AT THE LOW LEVEL REFLECTIONS AND BOUNCED LIGHT ARE LEFT OUT' : showroom.veil >= 1 ? `${showroom.title}   MAKING THE SEA FROM ITS GROUND` : `${showroom.title}   VIEW ${showroom.shot + 1} / ${showroom.shots}`);
                    place(caption.back, backLeft, 820);
                    if (frame.click && frame.click.left >= backLeft && frame.click.left <= backLeft + 220 && frame.click.top >= 820 && frame.click.top <= 850) { showroom.asked = showroom.place; frame.click = null; }
                }
            }
        }
        const laden = mining.hold >= MINING.capacity;
        say(holdValue, `${mining.hold.toFixed(1)} / ${MINING.capacity.toFixed(0)} T`);
        fill(holdBar, Math.round((mining.hold / MINING.capacity) * 24) / 24);
        ink(holdBar, laden ? rgb(AMBER) : rgb(ICE), UIVisual);
        say(holdNote, laden ? `HOLD FULL  RETURN TO ${helm.gateName}` : mining.reason ? mining.reason : `${mining.delivered.toFixed(1)} T DELIVERED`);
        ink(holdNote, laden || mining.reason ? rgb(AMBER) : rgb(HAZE));

        const picked = targets.probe.selected >= 0 ? rocks[targets.probe.selected]! : null;
        const advice = advise({
            hold: online.enabled ? 0 : mining.hold,
            target: picked === null ? 'none' : picked.foe !== undefined ? 'raider' : picked.big ? 'major' : 'rock',
            locked: targets.probe.locked,
            inRange: picked !== null && Math.hypot(picked.at.x, picked.at.y, picked.at.z) <= MINING.range,
            armed: mining.armed, firing: mining.firing, reason: mining.reason, combat: guns.view,
            mode: helm.mode, stopped: helm.order <= 0, away: ship.away, gate: helm.gateName, refit: refitDue(contract.completions) ? '' : refit.result,
            hostiles: foes.list.reduce((n, foe) => n + (foe.alive ? 1 : 0), 0),
        });
        if (online.enabled) {
            // In the station's hands the engine order is rung off, so that when she is let go she lies where she was left.
            if (inHand(online.mooring) && (helm.order !== 0 || helm.mode !== 'manual')) { setEngine(0); steady(); }
            if (online.link !== 'online') { advice.cue = ''; advice.urgent = true; advice.text = online.link === 'refused' ? `SECTOR REFUSED YOU   ${online.why}` : online.link === 'lost' ? 'LINK LOST   CALLING THE SECTOR AGAIN' : 'CALLING THE SECTOR'; }
            else if (online.mooring === 'docked') { advice.stage = 'mine'; advice.cue = ''; advice.urgent = dock.said.good; advice.text = dock.said.text || `DOCKED IN BERTH ${online.berth}`; }
            else if (online.mooring === 'docking') { advice.stage = 'mine'; advice.cue = ''; advice.urgent = false; advice.text = online.hold === 'NOT SAVED' ? `IN BERTH ${online.berth}   THE ANCHORAGE CANNOT RECORD IT YET   WAREHOUSE SHUT   TRYING AGAIN` : `THE ANCHORAGE HAS HER   BRINGING HER IN TO BERTH ${online.berth}`; advice.urgent = online.hold === 'NOT SAVED'; }
            else if (online.mooring === 'undocking') { advice.stage = 'mine'; advice.cue = ''; advice.urgent = false; advice.text = `CAST OFF   WAREHOUSE SHUT   THE ANCHORAGE IS TAKING HER OUT OF BERTH ${online.berth}`; }
            else if (online.mooring === 'assigned') {
                // A berth is kept for her: the helm is talked to its approach point, which is where the waypoint now is. When she is
                // taken in hand is the station's to say, and what it says still stands in the way is shown as it says it.
                const way = approach({ distance: Math.hypot(helm.gate.x, helm.gate.y, helm.gate.z), speed: ship.speed, order: helm.order, aligned: helm.mode === 'align', berth: online.berth });
                advice.stage = 'return'; advice.cue = way.cue; advice.urgent = way.cue !== ''; advice.text = way.text;
            }
            else if (mining.firing) advice.text = `MINING THE SHARED ROCK   ${tonnage(online.rock.remaining)} T LEFT`;
            else if (online.cargo >= GRAMS || (online.cargo > 0 && online.rock.remaining <= 0)) {
                // Ore worth a run is aboard: she asks the station for a berth. Which one, and whether there is one, is the station's to say.
                const refused = online.dock.why === 'NO BERTH FREE' && Date.now() - online.dock.at < 5000;
                advice.stage = 'mine'; advice.cue = refused ? '' : 'Dock'; advice.urgent = true; advice.text = refused ? 'NO BERTH FREE   BOTH ARE TAKEN   ASK AGAIN SHORTLY' : `ORE ABOARD   PRESS H TO ASK ${online.station.name} FOR A BERTH`;
            }
            else if (online.rock.remaining <= 0) { advice.cue = ''; advice.urgent = false; advice.text = online.stored > 0 ? 'THE ROCK IS MINED OUT   YOUR ORE IS IN THE WAREHOUSE' : 'THE ROCK IS MINED OUT'; }
            say(jobTitle, `SECTOR   ${online.sector}`);
            say(jobGoal, `SHARED ROCK 01     ${tonnage(online.rock.remaining)} / ${tonnage(online.rock.total)} T LEFT`);
            ink(jobState, online.link === 'online' ? rgb(ICE) : rgb(AMBER));
            say(jobHold, `YOUR HOLD   ${tonnage(online.cargo)} T`);
            ink(jobHold, mining.firing ? rgb(AMBER) : rgb(ICE));
            say(jobDelivered, online.credits > 0 ? `WAREHOUSE   ${tonnage(online.stored)} T     ${online.credits} CR` : `YOUR WAREHOUSE   ${tonnage(online.stored)} T`);
            ink(jobDelivered, online.docked ? rgb(AMBER) : online.stored > 0 ? rgb(ICE) : rgb(HAZE));
            say(jobState, online.link !== 'online' ? (online.link === 'refused' ? 'REFUSED' : online.link === 'lost' ? 'LINK LOST' : 'CONNECTING') : online.mooring === 'none' ? `${online.name}   ONLINE` : `${online.name}   BERTH ${online.berth}   ${online.mooring === 'assigned' ? 'KEPT' : online.mooring.toUpperCase()}`);
            fill(jobAboard, 0);
            fill(jobDone, Math.round(clamp(online.rock.total > 0 ? online.rock.remaining / online.rock.total : 0, 0, 1) * 200) / 200);
        }
        contract.stage = advice.stage; contract.cue = advice.cue; contract.text = advice.text;
        if (state.booted && briefed < 0 && !online.enabled) { briefed = ship.time; contract.issuedAt = ship.time; log.say(`CONTRACT ACCEPTED   ${titleOf(contract)}`, AMBER); }
        if (advice.stage !== stage) {
            if (advice.stage === 'return') log.say(online.enabled ? `ORE ABOARD   CARRY IT TO ${helm.gateName}` : `CONTRACT ORE ABOARD   RETURN TO ${helm.gateName}`, AMBER);
            stage = advice.stage;
        }
        const blink = 0.72 + 0.28 * Math.sin(ship.time * 6);
        place(job, across / 2 - JOB.w / 2, JOB.top);
        fade(job, ease((age - 0.25) / 0.6));
        place(jobLive, across / 2 - JOB.w / 2, JOB.top);
        fade(jobLive, ease((age - 0.25) / 0.6));
        if (!online.enabled) {
            const bounty = contract.kind === 'bounty';
            say(jobTitle, `CONTRACT ${pad(contract.number, 2)}`);
            say(jobGoal, bounty ? `DESTROY ${contract.goal} RAIDERS THAT COME FOR HER` : `MINE ${contract.goal} T OF ORE AND DELIVER IT TO THE GATE`);
            say(jobState, advice.stage === 'done' ? 'COMPLETE' : advice.stage === 'return' ? 'RETURN TO GATE' : 'IN PROGRESS');
            ink(jobState, advice.stage === 'done' ? rgb(ICE) : advice.stage === 'return' ? rgb(AMBER) : rgb(HAZE));
            say(jobHold, `IN HOLD   ${mining.hold.toFixed(1)} T`);
            ink(jobHold, advice.stage === 'return' ? rgb(AMBER) : rgb(HAZE));
            say(jobDelivered, bounty ? `DESTROYED   ${contract.delivered.toFixed(0)} / ${contract.goal}` : `DELIVERED   ${contract.delivered.toFixed(1)} / ${contract.goal} T`);
            // For a second after the contract moves on, its count is lit: a change of state, written twice, not a fade.
            if (contract.delivered > made) madeAt = ship.time;
            made = contract.delivered;
            const counted = ship.time - madeAt < 1;
            ink(jobDelivered, counted ? rgb(AMBER) : advice.stage === 'done' ? rgb(ICE) : rgb(HAZE));
            ink(jobDone, counted ? rgb(AMBER) : rgb(ICE), UIVisual);
            fill(jobAboard, Math.round(clamp((contract.delivered + (bounty ? 0 : mining.hold)) / contract.goal, 0, 1) * 40) / 40);
            ink(jobAboard, rgb(AMBER, 0.55), UIVisual);
            fill(jobDone, Math.round(clamp(contract.delivered / contract.goal, 0, 1) * 40) / 40);
        }
        say(jobHint, advice.text);
        // A label that only fades or blinks does it by its node's opacity, which the engine reads as it draws: writing the
        // colour of a Text has the label laid out again, and these were laid out every frame.
        ink(jobHint, advice.stage === 'done' && !advice.urgent ? rgb(ICE) : rgb(AMBER));
        fade(jobHint, advice.urgent ? blink : 0.9);
        const fitted = contract.done && !refitDue(contract.completions);
        const told = fitted ? ship.time - refit.installedAt : contract.done ? ship.time - contract.doneAt : briefed >= 0 ? ship.time - contract.issuedAt : -1;
        const showing = told >= 0 && told < CONTRACT.banner && (contract.done || !ship.away) && !refit.open;
        place(notice, across / 2, contract.done ? 292 : 250);
        fade(notice, showing ? clamp(told * 3, 0, 1) * clamp((CONTRACT.banner - told) * 1.2, 0, 1) : 0);
        say(noticeNote, fitted ? 'REFIT FITTED' : contract.done ? 'CONTRACT COMPLETE' : 'NEW CONTRACT');
        say(noticeName, fitted ? refit.result : contract.done ? resultOf(contract) : titleOf(contract));
        entries.forEach((entry, i) => {
            const line = logLines[i]!, old = ship.time - entry.at;
            say(line, `${stamp(entry.at)}   ${entry.text}`);
            ink(line, rgb(entry.tone));
            // In tenths: a line going out is on the glass's own canvas, which is drawn again whenever anything on it changes.
            fade(line, Math.round(clamp((12 - old) / 4, 0, 1) * 10) / 10 * (i === entries.length - 1 ? 1 : 0.7));
        });
        for (let i = entries.length; i < LOG_LINES; i++) say(logLines[i]!, '');

        const scale = screen.vpH > 0 ? screen.vpH / DESIGN.height : 1;
        state.waypointClamped = targets.probe.waypointClamped;
        state.selected = targets.probe.selected;
        state.current = targets.probe.current;
        state.locked = targets.probe.locked;
        state.picks = targets.probe.picks.map((pick) => ({ index: pick.index, x: pick.left * scale, y: pick.top * scale }));
        for (const name in state.stationSpots) if (!dock.spots[name]) delete state.stationSpots[name];
        state.stationShown = dock.shown;
        for (const name in dock.spots) state.stationSpots[name] = { x: dock.spots[name]!.left * scale, y: dock.spots[name]!.top * scale };
        for (const name in state.refitSpots) if (!yard.spots[name]) delete state.refitSpots[name];
        for (const name in yard.spots) state.refitSpots[name] = { x: yard.spots[name]!.left * scale, y: yard.spots[name]!.top * scale };
        for (const name in desk.spots) state.spots[name] = { x: desk.spots[name]!.left * scale, y: desk.spots[name]!.top * scale };
    };
}
