import { CONTRACT, advise, contract, credit, deliver, renew, stageOf, termsOf, titleOf, type Situation } from '../src/contract';
import { raiderHull, waveGap } from '../src/raiderMind';

const at: Situation = { hold: 0, target: 'none', locked: false, inRange: false, armed: false, firing: false, reason: '', combat: false, mode: 'manual', stopped: false, away: false, gate: 'KESTREL GATE' };
const told = (now: Partial<Situation>) => advise({ ...at, ...now });

describe('the first contract', () => {
    beforeEach(() => { Object.assign(contract, { number: 1, kind: 'ore', goal: CONTRACT.goal, issuedAt: 0, delivered: 0, done: false, doneAt: -1, completions: 0 }); });

    it('walks a hand that has read nothing from a rock to the beam, one order at a time', () => {
        expect(told({})).toMatchObject({ stage: 'mine', cue: 'Lock' });
        expect(told({ target: 'major' })).toMatchObject({ cue: 'Lock' });
        expect(told({ target: 'major' }).text).toMatch(/TOO LARGE/);
        expect(told({ target: 'raider' }).cue).toBe('');
        expect(told({ target: 'rock' }).text).toMatch(/ACQUIRING/);
        expect(told({ target: 'rock', locked: true })).toMatchObject({ cue: 'Close' });
        expect(told({ target: 'rock', locked: true, mode: 'approach', stopped: true })).toMatchObject({ cue: 'Engine75' });
        expect(told({ target: 'rock', locked: true, inRange: true })).toMatchObject({ cue: 'Mine' });
        expect(told({ target: 'rock', locked: true, inRange: true }).text).toMatch(/PRESS F/);
        expect(told({ target: 'rock', locked: true, inRange: true, armed: true, firing: true })).toMatchObject({ cue: '', urgent: false });
        expect(told({ target: 'rock', locked: true, inRange: true, armed: true, reason: 'EMITTER COOLING' }).text).toMatch(/EMITTER COOLING/);
        expect(told({ combat: true })).toMatchObject({ cue: 'Guns' });
    });

    it('sends her to the gate as soon as what is aboard and what is delivered make the tonnage', () => {
        expect(stageOf(CONTRACT.goal - 0.1)).toBe('mine');
        expect(stageOf(CONTRACT.goal)).toBe('return');
        expect(deliver(4, 10)).toBe(false);
        expect(stageOf(5.9)).toBe('mine');
        expect(stageOf(6)).toBe('return');
        expect(told({ hold: 6 })).toMatchObject({ stage: 'return', cue: 'Gate' });
        expect(told({ hold: 6 }).text).toMatch(/PRESS B.*KESTREL GATE/);
        expect(told({ hold: 6, mode: 'align', stopped: true })).toMatchObject({ cue: 'Engine75' });
        expect(told({ hold: 6, mode: 'align' })).toMatchObject({ cue: '', urgent: true });
        expect(told({ hold: 6, away: true })).toMatchObject({ cue: 'Orbit' });
        expect(told({ hold: 6, combat: true, target: 'raider' })).toMatchObject({ stage: 'return', cue: 'Gate' });
    });

    it('is complete once, at the delivery that makes the tonnage, and stays complete', () => {
        expect(deliver(0, 1)).toBe(false);
        expect(deliver(3.2, 2)).toBe(false);
        expect(contract).toMatchObject({ delivered: 3.2, done: false, completions: 0 });
        expect(deliver(9, 3)).toBe(true);
        expect(contract).toMatchObject({ delivered: CONTRACT.goal, done: true, doneAt: 3, completions: 1 });
        expect(deliver(25, 4)).toBe(false);
        expect(contract).toMatchObject({ delivered: CONTRACT.goal, done: true, doneAt: 3, completions: 1 });
        expect(stageOf(0)).toBe('done');
        expect(told({ hold: 30 })).toMatchObject({ stage: 'done', cue: '', urgent: false });
    });

    it('is followed by a bounty and then by more ore, each kind asking more than the last time', () => {
        expect([1, 2, 3, 4, 5, 6].map(termsOf)).toEqual([
            { kind: 'ore', goal: 10 }, { kind: 'bounty', goal: 3 }, { kind: 'ore', goal: 15 },
            { kind: 'bounty', goal: 4 }, { kind: 'ore', goal: 20 }, { kind: 'bounty', goal: 5 },
        ]);
        expect(termsOf(41)).toEqual({ kind: 'ore', goal: 30 });
        expect(termsOf(40)).toEqual({ kind: 'bounty', goal: 6 });
        expect(titleOf(termsOf(2))).toBe('DESTROY 3 RAIDERS');
        expect(renew(1)).toBe(null);
        deliver(10, 5);
        expect(renew(20)).toEqual({ kind: 'bounty', goal: 3 });
        expect(contract).toMatchObject({ number: 2, kind: 'bounty', goal: 3, issuedAt: 20, delivered: 0, done: false, completions: 1 });
    });

    it('a bounty counts raiders and nothing else, and sends her nowhere', () => {
        deliver(10, 5);
        renew(20);
        expect(stageOf(40)).toBe('hunt');
        expect(deliver(40, 21)).toBe(false);
        expect(contract.delivered).toBe(0);
        expect(told({}).text).toMatch(/NO RAIDERS IN SIGHT/);
        expect(told({ hostiles: 2 })).toMatchObject({ stage: 'hunt', cue: 'Lock' });
        expect(told({ hostiles: 2, target: 'raider', locked: true })).toMatchObject({ cue: '', urgent: false });
        expect(told({ hostiles: 2, away: true })).toMatchObject({ cue: 'Orbit' });
        expect(credit(2, 30)).toBe(false);
        expect(credit(1, 31)).toBe(true);
        expect(contract).toMatchObject({ delivered: 3, done: true, doneAt: 31, completions: 2 });
        expect(credit(1, 32)).toBe(false);
        expect(renew(40)).toEqual({ kind: 'ore', goal: 15 });
        expect(credit(1, 41)).toBe(false);
        expect(stageOf(15)).toBe('return');
    });

    it('raiders take more killing and come sooner with each contract she completes, up to a limit', () => {
        expect([0, 1, 2, 4, 9].map(raiderHull)).toEqual([9, 11, 13, 17, 17]);
        expect([0, 1, 4, 9].map(waveGap)).toEqual([40, 36, 24, 24]);
    });
});
