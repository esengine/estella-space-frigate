import { TextAlign, UIVisual } from 'esengine';
import { contract } from './contract';
import { clamp } from './flight';
import { ALERT, AMBER, ICE, rgb, type Frame, type Kit, type Rock } from './hudKit';
import { mining } from './hudMining';
import type { TargetProbe } from './hudTargets';
import { foes } from './raiders';
import { refit } from './refit';
import { ship } from './shipState';

const CALL = { most: 4, w: 420, h: 26, rise: 46, life: 1.6 } as const;
const EDGE = { h: 150, low: 0.35 } as const;
const RULE = { w: 520, top: 336, grow: 0.4, hold: 1.1, life: 1.7 } as const;
const SHIELD = 0x7cd3ff;

/** What the glass shows of this frame's events, for a check to read. */
export const feedback = { calls: 0, last: '', edge: 0, tone: '', rule: 0 };

/**
 * What the glass does the moment something happens, where the log only says it afterwards: tonnage rising off a rock as it
 * breaks, a raider's end called where she went, the edges of the glass lit when the ship is struck (the shield's colour while
 * it holds, the alarm's once it is the hull) and beating while the hull is low, and a rule drawn under a contract complete.
 * All of it is under one node, `Feedback`, which changes only while one of these is on the glass (hudEffects' LIVE).
 */
export function buildFeedback(kit: Kit, rocks: readonly Rock[], probe: TargetProbe): (frame: Frame) => void {
    const { root, textures, node, image, solid, label, fade, place, size, ink, say } = kit;
    const sheet = node(root, 'Feedback', { left: 0, top: 0, right: 0, bottom: 0 });
    const edges = [
        image(sheet, 'EdgeTop', { left: 0, right: 0, top: 0, height: EDGE.h }, textures.edgeTop, rgb(ALERT)),
        image(sheet, 'EdgeBottom', { left: 0, right: 0, bottom: 0, height: EDGE.h }, textures.edgeBottom, rgb(ALERT)),
    ];
    for (const edge of edges) fade(edge, 0);
    const rule = solid(sheet, 'ContractRule', { left: 0, top: RULE.top, width: 1, height: 2 }, rgb(AMBER));
    fade(rule, 0);
    const calls = Array.from({ length: CALL.most }, (_, i) => {
        const text = label(sheet, `Callout${i}`, { left: 0, top: 0, width: CALL.w, height: CALL.h }, { size: 19, color: rgb(AMBER), spacing: 2.4, align: TextAlign.Center });
        fade(text, 0);
        return { text, at: -10, left: 0, top: 0 };
    });

    let next = 0;
    const call = (frame: Frame, words: string, tone: number, left: number, top: number): void => {
        const slot = calls[next++ % calls.length]!;
        Object.assign(slot, { at: frame.time, left: clamp(left, CALL.w / 2 + 12, frame.across - CALL.w / 2 - 12), top: Math.max(top, 190) });
        say(slot.text, words);
        ink(slot.text, rgb(tone));
        feedback.calls++;
        feedback.last = words;
    };

    const spots = rocks.map(() => null as { left: number; top: number } | null);
    const alive = foes.list.map((foe) => foe.alive);
    let held: { left: number; top: number } | null = null;
    let broken = mining.broken, hold = mining.hold, delivered = mining.delivered, kills = foes.kills;
    let hull = ship.hull, shield = ship.shield, struck = 0, glanced = 0;
    let completions = contract.completions, installs = refit.installs, ruled = -10;

    return (frame) => {
        rocks.forEach((_, i) => { const s = probe.seen[i]; if (s?.visible) spots[i] = { left: s.left, top: s.top }; });
        const current = probe.current >= 0 ? probe.seen[probe.current] : undefined;
        if (current?.visible) held = { left: current.left, top: current.top };

        if (mining.broken !== broken) {
            const tonnes = mining.hold - hold;
            if (tonnes > 0) call(frame, `+${tonnes.toFixed(1)} T`, AMBER, held?.left ?? frame.across / 2, (held?.top ?? 420) - 30);
            broken = mining.broken;
        }
        if (mining.delivered > delivered + 1e-6) call(frame, `+${(mining.delivered - delivered).toFixed(1)} T DELIVERED`, ICE, frame.across / 2, 214);
        hold = mining.hold;
        delivered = mining.delivered;

        foes.list.forEach((foe, slot) => {
            if (alive[slot] && !foe.alive && foes.kills !== kills) {
                const index = rocks.findIndex((rock) => rock.foe === slot), at = index >= 0 ? spots[index] : null;
                const tally = contract.kind === 'bounty' ? `   ${contract.delivered.toFixed(0)} / ${contract.goal}` : '';
                call(frame, `RAIDER DOWN${tally}`, ICE, at?.left ?? frame.across / 2, (at?.top ?? 300) - 30);
                if (index >= 0) spots[index] = null;
            }
            alive[slot] = foe.alive;
        });
        kills = foes.kills;

        for (const slot of calls) {
            const age = frame.time - slot.at;
            if (age >= CALL.life) { fade(slot.text, 0); continue; }
            const up = 1 - Math.pow(1 - age / CALL.life, 3);
            place(slot.text, slot.left - CALL.w / 2, slot.top - CALL.rise * up);
            fade(slot.text, clamp(age * 10, 0, 1) * clamp((CALL.life - age) * 2.2, 0, 1));
        }

        // Struck through to the hull, the edges take the alarm's colour; while the shield takes it, the shield's.
        if (ship.hull < hull - 1e-4) struck = 1;
        else if (ship.shield < shield - 1e-4) glanced = 1;
        hull = ship.hull;
        shield = ship.shield;
        struck *= Math.exp(-frame.dt * 3.5);
        glanced *= Math.exp(-frame.dt * 6);
        const low = ship.hull < EDGE.low ? 0.28 + 0.2 * (0.5 + 0.5 * Math.sin(frame.time * 5.5)) : 0;
        const red = Math.max(struck * 0.8, low), blue = glanced * 0.5;
        const lit = Math.max(red, blue) < 0.02 ? 0 : Math.max(red, blue);
        for (const edge of edges) {
            if (lit > 0) ink(edge, rgb(red >= blue ? ALERT : SHIELD), UIVisual);
            fade(edge, Math.round(lit * 25) / 25);
        }
        feedback.edge = lit;
        feedback.tone = lit === 0 ? '' : red >= blue ? 'hull' : 'shield';

        if (contract.completions !== completions || refit.installs !== installs) { ruled = frame.time; completions = contract.completions; installs = refit.installs; }
        const since = frame.time - ruled;
        if (since < RULE.life) {
            const wide = Math.max(1, Math.round(RULE.w * (1 - Math.pow(1 - clamp(since / RULE.grow, 0, 1), 3))));
            size(rule, wide, 2);
            place(rule, frame.across / 2 - wide / 2, RULE.top);
            fade(rule, clamp((RULE.life - since) / (RULE.life - RULE.hold), 0, 1));
            feedback.rule = wide;
        } else {
            fade(rule, 0);
            feedback.rule = 0;
        }
    };
}
