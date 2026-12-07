import { Assets, GetWorld, Name, Res, SceneManager, Time, defineSystem, loadWork } from 'esengine';
import type { App, Entity } from 'esengine';
import { AMBER, DESIGN, FONTS, HAZE, ICE, createKit, rgb, type Textures } from './hudKit';
import { applyStoredGraphics } from './hudSettings';
import { SETTLED_FRAMES, pendingShaders } from './shaders';

const BAR = { width: 560, height: 2 };
const NAMES: Record<string, string> = { stage: 'CLEARING MOORINGS', frigate: 'HULL PLATING', gate: 'JUMP GATE', raider: 'CONTACT PROFILES', turret: 'TURRETS', guns: 'BATTERIES' };
const SHADE_SECONDS = 0.25;
const LIFT_SECONDS = 0.5;
const STAGED_SHARE = 0.96;

export const loading = { share: 0, done: false, cover: false, error: '' };

/** When each part of loading began and ended, in milliseconds from the first frame of the loading screen: for anyone asking what the wait is spent on. */
export const loadLog = { began: 0, subjects: [] as { label: string; at: number }[], bakedAt: 0, preparedAt: 0, stagedAt: 0, switchedAt: 0, settledAt: 0, frames: 0 };
(globalThis as { __spaceLoad?: typeof loadLog }).__spaceLoad = loadLog;
const since = (): number => Math.round(performance.now() - loadLog.began);

type Phase = 'working' | 'shading' | 'switching' | 'settling' | 'lifting' | 'gone';

export function installLoading(app: App, beforePrograms: () => Promise<void>): void {
    let fonts: { regular: number; strong: number } | null = null;
    let asked = false, baked = false, staged = false, target = 0, subject = '';
    let phase: Phase = 'working', clock = 0, quiet = 0;
    let screen: { canvas: Entity; update(dt: number): void; shade(amount: number): void; lift(amount: number): void } | null = null;

    app.addSystem(defineSystem([GetWorld(), Res(Time), Res(SceneManager)], (world, time, scenes) => {
        if (phase === 'gone') return;
        const booting = world.findEntityByName('BootCamera') !== null;
        if (!booting && phase === 'working') return;
        const dt = Math.min(time.delta, 0.05);
        if (!asked) {
            asked = true;
            loadLog.began = performance.now();
            loading.cover = true;
            applyStoredGraphics(app);
            const assets = app.getResource(Assets);
            void Promise.all([assets.loadFont(FONTS.regular), assets.loadFont(FONTS.strong)]).then(([regular, strong]) => { fonts = { regular: regular.handle, strong: strong.handle }; });
            loadWork().run((progress) => {
                target = progress.total > 0 ? STAGED_SHARE * progress.done / progress.total : STAGED_SHARE;
                if (progress.label !== subject) loadLog.subjects.push({ label: progress.label, at: since() });
                subject = progress.label;
            }).then(() => { baked = true; loadLog.bakedAt = since(); }, (error: unknown) => { loading.error = error instanceof Error ? error.message : String(error); });
            void scenes.prepare('main').then(() => { loadLog.preparedAt = since(); }).then(beforePrograms).then(() => scenes.readyRenderPrograms('main')).then(() => { staged = true; loadLog.stagedAt = since(); }, () => { staged = true; loadLog.stagedAt = since(); });
        }
        if (fonts && !screen) {
            const kit = createKit(world, {} as Textures, fonts);
            const canvas = world.findEntityByName('Hud')!;
            world.insert(canvas, Name, { value: 'Loading' });
            const shade = kit.solid(kit.root, 'LoadingShade', { left: 0, top: 0, right: 0, bottom: 0 }, rgb(0x000000));
            kit.fade(shade, 0);
            const centre = kit.pivot(kit.root, 'LoadingPivot', { left: DESIGN.width / 2, top: DESIGN.height / 2 + 150 });
            kit.label(centre, 'LoadingShip', { left: -BAR.width / 2, top: -86, width: BAR.width, height: 34 }, { size: 30, color: rgb(ICE), spacing: 9, content: 'ESV HALCYON' });
            kit.label(centre, 'LoadingClass', { left: -BAR.width / 2, top: -48, width: BAR.width, height: 16 }, { size: 11, color: rgb(HAZE, 0.9), spacing: 2.6, content: 'MERIDIAN CLASS FRIGATE', strong: false });
            kit.solid(centre, 'LoadingTrack', { left: -BAR.width / 2, top: 0, width: BAR.width, height: BAR.height }, rgb(HAZE, 0.22));
            const bar = kit.solid(centre, 'LoadingBar', { left: -BAR.width / 2, top: 0, width: 0, height: BAR.height }, rgb(ICE));
            const head = kit.glow(kit.solid(centre, 'LoadingHead', { left: -BAR.width / 2, top: -2, width: 26, height: BAR.height + 4 }, rgb(AMBER, 0.9)));
            const status = kit.label(centre, 'LoadingStatus', { left: -BAR.width / 2, top: 14, width: BAR.width - 80, height: 16 }, { size: 11, color: rgb(HAZE, 0.9), spacing: 2.2, strong: false });
            const percent = kit.label(centre, 'LoadingPercent', { left: BAR.width / 2 - 80, top: 14, width: 80, height: 16 }, { size: 11, color: rgb(ICE), spacing: 2.2, content: '0 %' });
            let breath = 0;
            screen = {
                canvas,
                shade: (amount) => kit.fade(shade, amount),
                lift: (amount) => kit.fade(kit.root, 1 - amount),
                update(step) {
                    loading.share += (target - loading.share) * Math.min(1, step * 5);
                    breath += step;
                    const across = BAR.width * loading.share;
                    kit.size(bar, across, BAR.height);
                    kit.place(head, -BAR.width / 2 + Math.max(0, across - 26), -2);
                    kit.fade(head, loading.share >= 0.999 ? 0 : 0.55 + 0.45 * Math.sin(breath * 5));
                    kit.say(percent, `${Math.round(loading.share * 100)} %`);
                    kit.say(status, loading.error ? 'FITTING OUT FAILED' : loading.share >= 0.999 ? 'READY TO GET UNDER WAY' : `FITTING OUT  ·  ${NAMES[subject] ?? (subject.startsWith('rock') ? 'ASTEROID FIELD' : 'SYSTEMS')}`);
                },
            };
        }
        if (!screen) return;
        clock += dt;
        if (!loadLog.settledAt) loadLog.frames++;
        if (phase === 'working' && baked && staged) { phase = 'shading'; clock = 0; subject = 'stage'; }
        if (phase === 'shading') {
            screen.shade(clock / SHADE_SECONDS);
            if (clock >= SHADE_SECONDS) {
                phase = 'switching';
                void scenes.switchTo('main').then(() => { phase = 'settling'; quiet = 0; loadLog.switchedAt = since(); }, (error: unknown) => { loading.error = error instanceof Error ? error.message : String(error); });
            }
        }
        if (phase === 'settling') {
            quiet = pendingShaders(app) === 0 ? quiet + 1 : 0;
            if (quiet >= SETTLED_FRAMES) { phase = 'lifting'; clock = 0; target = 1; loading.share = 1; loadLog.settledAt = since(); }
        }
        screen.update(dt);
        if (phase === 'lifting') {
            screen.lift(clock / LIFT_SECONDS);
            if (clock >= LIFT_SECONDS) {
                world.despawn(screen.canvas);
                screen = null;
                phase = 'gone';
                loading.done = true;
                loading.cover = false;
                loadWork().release();
            }
        }
    }));
}
