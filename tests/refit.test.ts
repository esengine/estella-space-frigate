import { advise, contract, type Situation } from '../src/contract';
import { FIT, REFITS, install, offerOf, refit, refitDue } from '../src/refit';

const fresh = () => ({ capacity: 40, recharge: 0.055 });
const done: Situation = { hold: 0, target: 'none', locked: false, inRange: false, armed: false, firing: false, reason: '', combat: false, mode: 'manual', stopped: false, away: false, gate: 'KESTREL GATE' };

describe('the free refit', () => {
    beforeEach(() => {
        Object.assign(refit, { choice: '', installs: 0, installedAt: -1, result: '', open: false, picked: '' });
        Object.assign(FIT, { shield: 1, loading: 1 });
        Object.assign(contract, { number: 1, kind: 'ore', goal: 10, delivered: 10, done: true, doneAt: 5, completions: 1 });
    });

    it('is owed from the contract being complete until it is fitted, and not before', () => {
        expect(refitDue(0)).toBe(false);
        expect(refitDue(1)).toBe(true);
        expect(advise({ ...done, refit: '' })).toMatchObject({ stage: 'done', cue: 'Refit', urgent: true });
        expect(advise({ ...done, refit: '' }).text).toMatch(/PRESS U/);
        install('hold', fresh(), 9, 1);
        expect(refitDue(1)).toBe(false);
        expect(advise({ ...done, refit: refit.result })).toMatchObject({ cue: '', urgent: false });
        expect(advise({ ...done, refit: refit.result }).text).toMatch(/REFIT FITTED.*40 T.*60 T/);
    });

    it('the hold refit carries 60 tonnes where she carried 40, and leaves the capacitor alone', () => {
        const tuning = fresh();
        expect(REFITS.hold.change(tuning)).toBe('40 T  >  60 T');
        expect(install('hold', tuning, 12, 1)).toBe(true);
        expect(tuning).toEqual({ capacity: 60, recharge: 0.055 });
        expect(refit).toMatchObject({ choice: 'hold', installs: 1, installedAt: 12, result: 'ORE HOLD  40 T  >  60 T', open: false });
    });

    it('the capacitor refit recharges half again as fast, and leaves the hold alone', () => {
        const tuning = fresh();
        expect(install('capacitor', tuning, 3, 1)).toBe(true);
        expect(tuning.capacity).toBe(40);
        expect(tuning.recharge).toBeCloseTo(0.0825, 9);
        expect(refit).toMatchObject({ choice: 'capacitor', installs: 1, result: 'CAPACITOR RECHARGE  +50 %' });
    });

    it('is fitted once a contract: nothing more is fitted until another contract is complete', () => {
        const tuning = fresh();
        install('hold', tuning, 1, 1);
        expect(install('hold', tuning, 2, 1)).toBe(false);
        expect(install('shield', tuning, 3, 1)).toBe(false);
        expect(tuning).toEqual({ capacity: 60, recharge: 0.055 });
        expect(refit).toMatchObject({ choice: 'hold', installs: 1, installedAt: 1 });
    });

    it('each contract offers two, the pair goes round, and only one of the pair on offer can be fitted', () => {
        expect([1, 2, 3, 4, 5].map(offerOf)).toEqual([['hold', 'capacitor'], ['shield', 'guns'], ['capacitor', 'shield'], ['hold', 'guns'], ['hold', 'capacitor']]);
        const tuning = fresh();
        expect(install('guns', tuning, 1, 1)).toBe(false);
        expect(install('capacitor', tuning, 2, 1)).toBe(true);
        expect(install('hold', tuning, 3, 2)).toBe(false);
        expect(install('shield', tuning, 4, 2)).toBe(true);
        expect(FIT).toEqual({ shield: 1.5, loading: 1 });
        expect(refit).toMatchObject({ choice: 'shield', installs: 2, installedAt: 4, result: 'SHIELD GENERATOR  +50 %' });
        expect(install('shield', tuning, 5, 3)).toBe(true);
        expect(install('guns', tuning, 6, 4)).toBe(true);
        expect(FIT.shield).toBeCloseTo(2.25, 9);
        expect(FIT.loading).toBeCloseTo(1.25, 9);
    });
});
