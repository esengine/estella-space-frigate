export const CONTRACT = { goal: 10, banner: 7 } as const;

export type Stage = 'mine' | 'return' | 'hunt' | 'done';
export type Kind = 'ore' | 'bounty';
export interface Terms { kind: Kind; goal: number }

// Contracts come one after another, ore and bounty in turn, each asking a little more than the one of its kind before it.
export const termsOf = (number: number): Terms => {
    const round = Math.floor((Math.max(1, number) - 1) / 2);
    return number % 2 === 1 ? { kind: 'ore', goal: Math.min(30, CONTRACT.goal + 5 * round) } : { kind: 'bounty', goal: Math.min(6, 3 + round) };
};
export const titleOf = (terms: Terms): string => (terms.kind === 'ore' ? `MINE ${terms.goal} T OF ORE FOR THE GATE` : `DESTROY ${terms.goal} RAIDERS`);
export const resultOf = (terms: Terms): string => (terms.kind === 'ore' ? `${terms.goal} T OF ORE DELIVERED` : `${terms.goal} RAIDERS DESTROYED`);

export interface Situation {
    hold: number;
    target: 'none' | 'rock' | 'major' | 'raider';
    locked: boolean;
    inRange: boolean;
    armed: boolean;
    firing: boolean;
    reason: string;
    combat: boolean;
    mode: string;
    hostiles?: number;
    stopped: boolean;
    away: boolean;
    gate: string;
    refit?: string;
}

export interface Advice { stage: Stage; text: string; cue: string; urgent: boolean }

export const contract = {
    number: 1,
    kind: 'ore' as Kind,
    goal: CONTRACT.goal as number,
    issuedAt: 0,
    delivered: 0,
    done: false,
    doneAt: -1,
    completions: 0,
    stage: 'mine' as Stage,
    cue: '',
    text: '',
};

export const stageOf = (hold: number): Stage => (contract.done ? 'done' : contract.kind === 'bounty' ? 'hunt' : hold + contract.delivered >= contract.goal - 1e-6 ? 'return' : 'mine');

function make(kind: Kind, amount: number, time: number): boolean {
    if (contract.done || contract.kind !== kind || amount <= 0) return false;
    contract.delivered = Math.min(contract.goal, Math.round((contract.delivered + amount) * 10) / 10);
    if (contract.delivered < contract.goal) return false;
    contract.done = true;
    contract.doneAt = time;
    contract.completions++;
    return true;
}

export const deliver = (tonnes: number, time: number): boolean => make('ore', tonnes, time);
export const credit = (kills: number, time: number): boolean => make('bounty', kills, time);

export function renew(time: number): Terms | null {
    if (!contract.done) return null;
    const terms = termsOf(contract.number + 1);
    Object.assign(contract, { number: contract.number + 1, kind: terms.kind, goal: terms.goal, issuedAt: time, delivered: 0, done: false });
    return terms;
}

export function advise(s: Situation): Advice {
    const stage = stageOf(s.hold);
    const say = (text: string, cue = '', urgent = cue !== ''): Advice => ({ stage, text, cue, urgent });
    if (stage === 'done') return s.refit === undefined ? say('CONTRACT COMPLETE   THE SHIP IS YOURS') : s.refit === '' ? say('CONTRACT COMPLETE   PRESS U TO CLAIM A FREE REFIT', 'Refit') : say(`REFIT FITTED   ${s.refit}`);
    if (stage === 'hunt') {
        if (s.away) return say('LEAVE THE PLANET   PRESS P FOR ORBIT', 'Orbit');
        if (s.target === 'raider') return say(s.locked ? 'RAIDER LOCKED   THE GUNS ENGAGE IT' : 'ACQUIRING LOCK   STAND BY');
        if ((s.hostiles ?? 0) > 0) return say('RAIDERS IN THE FIELD   PRESS T TO LOCK ONE', 'Lock');
        return say('NO RAIDERS IN SIGHT   THE NEXT WAVE IS ON ITS WAY');
    }
    if (stage === 'return') {
        if (s.away) return say('LEAVE THE PLANET   PRESS P FOR ORBIT', 'Orbit');
        if (s.mode !== 'align') return say(`ORE ABOARD   PRESS B TO STEER FOR ${s.gate}`, 'Gate');
        if (s.stopped) return say('ENGINE STOPPED   PRESS W TO GET UNDER WAY', 'Engine75');
        return say(`ON COURSE   FLY INTO THE ${s.gate} MARKER TO DELIVER`, '', true);
    }
    if (s.combat) return say('PRESS G TO LEAVE COMBAT MODE AND MINE', 'Guns');
    if (s.target === 'none') return say('PRESS T OR CLICK A ROCK TO LOCK IT', 'Lock');
    if (s.target === 'raider') return say('RAIDER LOCKED   THE GUNS ENGAGE IT   MINE WHEN IT IS DOWN');
    if (s.target === 'major') return say('TOO LARGE TO MINE   PRESS T FOR ANOTHER ROCK', 'Lock');
    if (!s.locked) return say('ACQUIRING LOCK   STAND BY');
    if (!s.inRange) {
        if (s.mode !== 'approach') return say('OUT OF BEAM RANGE   PRESS V TO CLOSE IN', 'Close');
        if (s.stopped) return say('ENGINE STOPPED   PRESS W TO GET UNDER WAY', 'Engine75');
        return say('CLOSING ON THE ROCK   STAND BY');
    }
    if (!s.armed) return say('ROCK IN RANGE   PRESS F TO START THE MINING BEAM', 'Mine');
    if (s.firing) return say('MINING   KEEP THE LOCK UNTIL THE ROCK BREAKS');
    if (s.reason) return say(`BEAM HELD   ${s.reason}   IT RESUMES BY ITSELF`);
    return say('MINING BEAM ARMED   STAND BY');
}
