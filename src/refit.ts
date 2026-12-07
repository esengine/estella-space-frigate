export type RefitChoice = 'hold' | 'capacitor' | 'shield' | 'guns';

export interface Tuning { capacity: number; recharge: number }

// What a refit of the shield or the guns changes: how fast the shield comes back and how fast a turret loads, as shares of
// what she left the yard with.
export const FIT = { shield: 1, loading: 1 };

export const REFITS = {
    hold: { title: 'ORE HOLD', change: (t: Tuning) => `${t.capacity} T  >  ${Math.round(t.capacity * 1.5)} T`, gain: 'CARRY HALF AGAIN AS MUCH ORE' },
    capacitor: { title: 'CAPACITOR RECHARGE', change: () => '+50 %', gain: 'THE MINING BEAM IS READY SOONER' },
    shield: { title: 'SHIELD GENERATOR', change: () => '+50 %', gain: 'THE SHIELD COMES BACK FASTER' },
    guns: { title: 'AUTOLOADERS', change: () => '+25 %', gain: 'EVERY TURRET LOADS FASTER' },
} as const;

export const SLOTS = [{ key: 'J', code: 'KeyJ' }, { key: 'K', code: 'KeyK' }] as const;

const OFFERS: readonly (readonly [RefitChoice, RefitChoice])[] = [['hold', 'capacitor'], ['shield', 'guns'], ['capacitor', 'shield'], ['hold', 'guns']];

// Each contract's refit is a choice of two, and which two goes round.
export const offerOf = (completions: number): readonly [RefitChoice, RefitChoice] => OFFERS[(Math.max(1, completions) - 1) % OFFERS.length]!;

export const refit = {
    choice: '' as RefitChoice | '',
    installs: 0,
    installedAt: -1,
    result: '',
    open: false,
    picked: '' as RefitChoice | '',
};

export const refitDue = (completions: number): boolean => refit.installs < completions;

export function install(choice: RefitChoice, tuning: Tuning, time: number, completions = refit.installs + 1): boolean {
    if (!refitDue(completions) || !offerOf(refit.installs + 1).includes(choice)) return false;
    if (choice === 'hold') {
        const before = tuning.capacity;
        tuning.capacity = Math.round(before * 1.5);
        refit.result = `ORE HOLD  ${before} T  >  ${tuning.capacity} T`;
    } else if (choice === 'capacitor') {
        tuning.recharge *= 1.5;
        refit.result = 'CAPACITOR RECHARGE  +50 %';
    } else if (choice === 'shield') {
        FIT.shield *= 1.5;
        refit.result = 'SHIELD GENERATOR  +50 %';
    } else {
        FIT.loading *= 1.25;
        refit.result = 'AUTOLOADERS  +25 %';
    }
    refit.choice = choice;
    refit.installs++;
    refit.installedAt = time;
    refit.open = false;
    refit.picked = '';
    return true;
}
