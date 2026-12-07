// Pure-Node unit tests for Gen 1-9 sleep-turn mapping and Endgame Puzzle Mode.
// Runs with zero external dependencies (no @pkmn/sim or node_modules required):
//   taskset -c 15 nice -n 19 node source/test/puzzles-unit.mjs
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {
  sleepTurnRange, sleepTurnsToTime, sleepTimeToTurns,
  sleepTurnOptions, formatSleepRollOption, formatSleepSummary,
} from '../engine/sleep.mjs';
import {
  normalizePack, normalizePuzzle, resolveCanonicalAction, choiceToCanonical,
  canonicalActionsMatch, gradeAction, getAntiSpoilerState, mergeSpoilerSets,
  computeEffectiveSpeed, formatSpeedBadge, formatEloBadge,
  selectDisplayedActions, buildSolutionLine, buildActionLine,
  canPlayUnsolvedRefutation, shouldRevealSpoilersBeforeStep,
  PUZZLE_MODES, DIFFICULTIES,
} from '../app/puzzle-logic.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

// ---------------------------------------------------------------- 1. Sleep-turn mapping (Gens 1/2/3/4/5/9)
test('sleepTurnRange across Gens 1, 2, 3, 4, 5, 9', () => {
  assert.deepEqual(sleepTurnRange(1), {min: 1, max: 7, defaultTurns: 4, wakeConsumesTurn: true});
  assert.deepEqual(sleepTurnRange(2), {min: 0, max: 6, defaultTurns: 3, wakeConsumesTurn: false});
  assert.deepEqual(sleepTurnRange(3), {min: 0, max: 4, defaultTurns: 2, wakeConsumesTurn: false});
  assert.deepEqual(sleepTurnRange(4), {min: 0, max: 4, defaultTurns: 2, wakeConsumesTurn: false});
  assert.deepEqual(sleepTurnRange(5), {min: 0, max: 3, defaultTurns: 2, wakeConsumesTurn: false});
  assert.deepEqual(sleepTurnRange(9), {min: 0, max: 3, defaultTurns: 2, wakeConsumesTurn: false});
});

test('sleepTurnsToTime fixes Gen 2-9 off-by-one (time = N + 1) and preserves Gen 1 (1-7)', () => {
  // Gen 5-9: 0 -> time 1 (wakes this turn), 1 -> 2, 2 -> 3 (Rest), 3 -> 4
  for (const gen of [5, 9]) {
    assert.equal(sleepTurnsToTime(0, gen), 1);
    assert.equal(sleepTurnsToTime(1, gen), 2);
    assert.equal(sleepTurnsToTime(2, gen), 3);
    assert.equal(sleepTurnsToTime(3, gen), 4);
    assert.equal(sleepTurnsToTime(99, gen), 4); // clamped to max 3 -> time 4
    assert.equal(sleepTurnsToTime(-5, gen), 1); // clamped to min 0 -> time 1
  }
  // Gen 3-4: 0..4 -> time 1..5
  for (const gen of [3, 4]) {
    assert.equal(sleepTurnsToTime(0, gen), 1);
    assert.equal(sleepTurnsToTime(4, gen), 5);
    assert.equal(sleepTurnsToTime(6, gen), 5);
  }
  // Gen 2: 0..6 -> time 1..7
  assert.equal(sleepTurnsToTime(0, 2), 1);
  assert.equal(sleepTurnsToTime(2, 2), 3);
  assert.equal(sleepTurnsToTime(6, 2), 7);
  // Gen 1: 1..7 directly
  assert.equal(sleepTurnsToTime(1, 1), 1);
  assert.equal(sleepTurnsToTime(2, 1), 2);
  assert.equal(sleepTurnsToTime(7, 1), 7);
  assert.equal(sleepTurnsToTime(0, 1), 1);
});

test('sleepTimeToTurns roundtrips cleanly across Gens 1/2/3/4/5/9', () => {
  for (const gen of [1, 2, 3, 4, 5, 9]) {
    const {min, max} = sleepTurnRange(gen);
    for (let n = min; n <= max; n++) {
      assert.equal(sleepTimeToTurns(sleepTurnsToTime(n, gen), gen), n, `gen ${gen}, n=${n}`);
    }
  }
});

test('sleepTurnOptions and formatSleepRollOption human-readable labels', () => {
  const g9 = sleepTurnOptions(9);
  assert.equal(g9.length, 4);
  assert.equal(g9[0][0], 0);
  assert.match(g9[0][1], /wakes this turn/i);
  assert.match(g9[2][1], /Rest/i);
  assert.equal(sleepTurnOptions(3).length, 5);
  assert.equal(sleepTurnOptions(2).length, 7);
  assert.equal(sleepTurnOptions(1).length, 7);

  // dice.js int:slp:* formatting
  assert.equal(formatSleepRollOption(2, 9), '1 turn asleep');
  assert.equal(formatSleepRollOption(3, 9), '2 turns asleep');
  assert.equal(formatSleepRollOption(4, 9), '3 turns asleep');
  assert.equal(formatSleepRollOption(1, 9), '0 (wakes this turn)');
  assert.equal(formatSleepRollOption(1, 1), '1 turn asleep');
  assert.equal(formatSleepRollOption(7, 1), '7 turns asleep');
  assert.equal(formatSleepSummary(0, 9), 'wakes');
  assert.equal(formatSleepSummary(2, 9), '2t');
});

// ---------------------------------------------------------------- 2. Canonical action resolution
const mockRequest = {
  active: [{
    canTerastallize: 'Fairy',
    moves: [
      {move: 'Calm Mind', id: 'calmmind', pp: 16, maxpp: 32, disabled: false},
      {move: 'Moonblast', id: 'moonblast', pp: 12, maxpp: 24, disabled: false},
      {move: 'Psyshock', id: 'psyshock', pp: 0, maxpp: 16, disabled: false},
      {move: 'Shadow Ball', id: 'shadowball', pp: 10, maxpp: 24, disabled: true},
    ],
  }],
  side: {
    pokemon: [
      {ident: 'p1: Iron Valiant', details: 'Iron Valiant', condition: '240/289', active: true},
      {ident: 'p1: Kingambit', details: 'Kingambit, M', condition: '0 fnt', active: false},
      {ident: 'p1: Tusk', details: 'Great Tusk', condition: '310/371', active: false},
      {ident: 'p1: Ogerpon', details: 'Ogerpon-Wellspring, F', condition: '200/301', active: false},
    ],
  },
};

test('resolveCanonicalAction resolves moves, Tera, and reordered switches dynamically', () => {
  const m1 = resolveCanonicalAction({kind: 'move', id: 'moonblast', tera: true}, mockRequest);
  assert.equal(m1.ok, true);
  assert.equal(m1.choice, 'move 2 terastallize');

  const m2 = resolveCanonicalAction({kind: 'move', id: 'calmmind'}, mockRequest);
  assert.equal(m2.ok, true);
  assert.equal(m2.choice, 'move 1');

  // Disabled / 0 PP rejected
  assert.equal(resolveCanonicalAction({kind: 'move', id: 'psyshock'}, mockRequest).ok, false);
  assert.equal(resolveCanonicalAction({kind: 'move', id: 'shadowball'}, mockRequest).ok, false);

  // Switch by species resolves even when nicknamed ("Tusk") and skips fainted slot 2
  const sw1 = resolveCanonicalAction({kind: 'switch', species: 'Great Tusk'}, mockRequest);
  assert.equal(sw1.ok, true);
  assert.equal(sw1.choice, 'switch 3');

  // Fainted switch target rejected
  assert.equal(resolveCanonicalAction({kind: 'switch', species: 'Kingambit'}, mockRequest).ok, false);

  // Reordered team resolves to new slot index (never hardcoded switch index!)
  const reorderedReq = {
    ...mockRequest,
    side: {pokemon: [mockRequest.side.pokemon[0], mockRequest.side.pokemon[3], mockRequest.side.pokemon[1], mockRequest.side.pokemon[2]]},
  };
  const swReordered = resolveCanonicalAction({kind: 'switch', species: 'Great Tusk'}, reorderedReq);
  assert.equal(swReordered.ok, true);
  assert.equal(swReordered.choice, 'switch 4');
});

test('choiceToCanonical + canonicalActionsMatch roundtrip', () => {
  const c1 = choiceToCanonical('move 2', 'terastallize', mockRequest);
  assert.equal(canonicalActionsMatch(c1, {kind: 'move', id: 'moonblast', tera: true}), true);
  assert.equal(canonicalActionsMatch(c1, {kind: 'move', id: 'moonblast', tera: false}), false);

  const c2 = choiceToCanonical('switch 3', '', mockRequest);
  assert.equal(canonicalActionsMatch(c2, {kind: 'switch', species: 'Great Tusk'}), true);
  assert.equal(canonicalActionsMatch(c2, {kind: 'switch', species: 'Kingambit'}), false);
});

// ---------------------------------------------------------------- 3. Grading tiers
test('gradeAction enforces exact Best (<=2%), Good (2-8%), Blunder (>8%) tiers', () => {
  const actions = [
    {act: {kind: 'move', id: 'moonblast', tera: true}, label: 'Moonblast + Tera', winPct: 95.0, regretPct: 0.0},
    {act: {kind: 'move', id: 'moonblast', tera: false}, label: 'Moonblast', winPct: 93.0, regretPct: 2.0},
    {act: {kind: 'move', id: 'calmmind'}, label: 'Calm Mind', winPct: 92.9, regretPct: 2.1},
    {act: {kind: 'switch', species: 'Great Tusk'}, label: 'Switch → Great Tusk', winPct: 87.0, regretPct: 8.0},
    {act: {kind: 'switch', species: 'Ogerpon-Wellspring'}, label: 'Switch → Ogerpon', winPct: 86.9, regretPct: 8.1},
  ];
  assert.equal(gradeAction({kind: 'move', id: 'moonblast', tera: true}, actions).tier, 'best');
  assert.equal(gradeAction({kind: 'move', id: 'moonblast', tera: false}, actions).tier, 'best');
  assert.equal(gradeAction({kind: 'move', id: 'calmmind'}, actions).tier, 'good');
  assert.equal(gradeAction({kind: 'switch', species: 'Great Tusk'}, actions).tier, 'good');
  assert.equal(gradeAction({kind: 'switch', species: 'Ogerpon-Wellspring'}, actions).tier, 'blunder');
  // Unlisted action is a blunder
  assert.equal(gradeAction({kind: 'move', id: 'tackle'}, actions).tier, 'blunder');
  // Follow-up PV step without action table uses expectedAct
  assert.equal(gradeAction({kind: 'switch', species: 'Great Tusk'}, null, {kind: 'switch', species: 'Great Tusk'}).tier, 'best');
  assert.equal(gradeAction({kind: 'switch', species: 'Kingambit'}, null, {kind: 'switch', species: 'Great Tusk'}).tier, 'blunder');
});

// ---------------------------------------------------------------- 4. Anti-spoiler guard transitions & spoiler merge
test('getAntiSpoilerState transitions cleanly across none / OTS / CTS / solved', () => {
  const none = getAntiSpoilerState(null);
  assert.equal(none.active, false);
  assert.equal(none.hideOppPicker, false);
  assert.equal(none.hideFoeCalcs, false);
  assert.equal(none.lockFoeTeams, false);

  const otsUnsolved = getAntiSpoilerState({solved: false, puzzle: {mode: 'ots_forced_win', hideFoeSets: false}});
  assert.equal(otsUnsolved.active, true);
  assert.equal(otsUnsolved.hideOppPicker, true);
  assert.equal(otsUnsolved.hideFoeCalcs, false);
  assert.equal(otsUnsolved.lockFoeTeams, false);
  assert.equal(otsUnsolved.lockEdit, true);
  assert.equal(otsUnsolved.lockDice, true);

  const ctsUnsolved = getAntiSpoilerState({solved: false, puzzle: {mode: 'cts_cover_all_sets', hideFoeSets: true}});
  assert.equal(ctsUnsolved.active, true);
  assert.equal(ctsUnsolved.hideOppPicker, true);
  assert.equal(ctsUnsolved.hideFoeCalcs, true);
  assert.equal(ctsUnsolved.hideFoeTooltips, true);
  assert.equal(ctsUnsolved.lockFoeTeams, true);
  assert.equal(ctsUnsolved.lockEdit, true);
  assert.equal(ctsUnsolved.lockDice, true);

  const ctsSolved = getAntiSpoilerState({solved: true, puzzle: {mode: 'cts_cover_all_sets', hideFoeSets: true}});
  assert.equal(ctsSolved.active, false);
  assert.equal(ctsSolved.hideOppPicker, false);
  assert.equal(ctsSolved.hideFoeCalcs, false);
  assert.equal(ctsSolved.lockFoeTeams, false);
  assert.equal(ctsSolved.lockEdit, false);
  assert.equal(ctsSolved.lockDice, false);
});

test('mergeSpoilerSets unlocks CTS foe sets cleanly (both 1D foe array and 2D pair)', () => {
  const cur = [
    [{name: 'Iron Valiant', species: 'Iron Valiant', item: 'Booster Energy', moves: ['Moonblast']}],
    [{name: 'Kingambit', species: 'Kingambit', item: '', moves: ['Tackle']}],
  ];
  const foeReveal = [{name: 'Kingambit', species: 'Kingambit', item: 'Black Glasses', ability: 'Supreme Overlord', moves: ['Sucker Punch', 'Kowtow Cleave', 'Iron Head', 'Swords Dance'], teraType: 'Dark'}];
  const merged = mergeSpoilerSets(cur, foeReveal, 1);
  assert.equal(merged[0][0].item, 'Booster Energy');
  assert.equal(merged[1][0].item, 'Black Glasses');
  assert.equal(merged[1][0].moves.length, 4);
  assert.equal(merged[1][0].pasted, true);
});

// ---------------------------------------------------------------- 5. Mock HUMAN_PUZZLES_SAMPLER_30.json validation
function makeMockPuzzle(i, mode) {
  const side = i % 2 === 0 ? 'p1' : 'p2';
  const turn = 18 + (i % 7);
  const diff = DIFFICULTIES[i % DIFFICULTIES.length];
  const players = side === 'p1' ? ['You', 'Opponent'] : ['Opponent', 'You'];
  const log = [
    '|gen|9',
    '|tier|[Gen 9] OU',
    `|player|p1|${players[0]}|1|`,
    `|player|p2|${players[1]}|2|`,
    '|start',
    '|switch|p1a: Iron Valiant|Iron Valiant|289/289',
    '|switch|p2a: Kingambit|Kingambit, M|341/341',
    `|turn|${turn}`,
  ].join('\n');
  return {
    id: `${mode}_${String(i + 1).padStart(2, '0')}`,
    mode,
    difficulty: diff,
    side,
    puzzleTurn: turn,
    hideFoeSets: mode === 'cts_cover_all_sets',
    replay: {id: `pz-${mode}-${i}`, format: '[Gen 9] OU', formatid: 'gen9ou', players, log},
    sets: [
      [{name: 'Iron Valiant', species: 'Iron Valiant', item: 'Booster Energy', ability: 'Quark Drive', moves: ['Moonblast', 'Close Combat', 'Encore', 'Destiny Bond'], nature: 'Timid', evs: {hp: 0, atk: 0, def: 0, spa: 252, spd: 4, spe: 252}, ivs: {hp: 31, atk: 0, def: 31, spa: 31, spd: 31, spe: 31}, level: 100, teraType: 'Fairy'}],
      mode === 'cts_cover_all_sets' ? [null] : [{name: 'Kingambit', species: 'Kingambit', item: 'Leftovers', ability: 'Supreme Overlord', moves: ['Sucker Punch', 'Kowtow Cleave', 'Iron Head', 'Swords Dance'], nature: 'Adamant', evs: {hp: 252, atk: 252, def: 0, spa: 0, spd: 4, spe: 0}, ivs: {hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31}, level: 100, teraType: 'Dark'}],
    ],
    ...(mode === 'cts_cover_all_sets' ? {
      spoilerSets: [{name: 'Kingambit', species: 'Kingambit', item: 'Black Glasses', ability: 'Supreme Overlord', moves: ['Sucker Punch', 'Kowtow Cleave', 'Iron Head', 'Swords Dance'], teraType: 'Dark'}],
      worldBreakdown: [
        {label: 'Black Glasses Tera Dark', weightPct: 58.2, minWinPctByAct: {Encore: 91.0, 'Close Combat': 18.0}},
        {label: 'Leftovers Tera Flying', weightPct: 41.8, minWinPctByAct: {Encore: 88.5, 'Close Combat': 94.0}},
      ],
    } : {}),
    ...(mode === 'play_to_outs' ? {
      mcStats: {n: 100, bestWinPct: 38.0, secondWinPct: 16.0, critRate: 12.5, missRate: 8.0, statusRate: 10.0},
    } : {}),
    actions: [
      {act: {kind: 'move', id: 'encore'}, label: 'Encore', winPct: mode === 'play_to_outs' ? 38.0 : 94.5, minWinPct: mode === 'play_to_outs' ? 34.0 : 92.0, policyPct: 24.0, isBest: true},
      {act: {kind: 'move', id: 'closecombat'}, label: 'Close Combat', winPct: mode === 'play_to_outs' ? 16.0 : 52.0, isTrap: mode === 'cts_cover_all_sets'},
      {act: {kind: 'switch', species: 'Great Tusk'}, label: 'Switch → Great Tusk', winPct: 12.0},
    ],
    pv: mode === 'ots_forced_win' ? [
      {turn, requestState: 'move', myAct: {kind: 'move', id: 'encore'}, oppAct: {kind: 'move', id: 'swordsdance'}, seed: [1, 2, 3, 4], forced: [{key: 'roll:Moonblast', value: 15}]},
      {turn: turn + 1, requestState: 'move', myAct: {kind: 'move', id: 'closecombat'}, oppAct: {kind: 'move', id: 'swordsdance'}, seed: [5, 6, 7, 8], forced: []},
    ] : [],
  };
}

test('Mock HUMAN_PUZZLES_SAMPLER_30.json (30 puzzles across all 3 modes) validates cleanly', () => {
  const mockPack = {
    version: '1.0',
    title: 'Gen 9 OU Human Puzzles Sampler (30)',
    puzzles: [
      ...Array.from({length: 10}, (_, i) => makeMockPuzzle(i, 'ots_forced_win')),
      ...Array.from({length: 10}, (_, i) => makeMockPuzzle(i, 'cts_cover_all_sets')),
      ...Array.from({length: 10}, (_, i) => makeMockPuzzle(i, 'play_to_outs')),
    ],
  };
  const res = normalizePack(mockPack);
  assert.equal(res.ok, true);
  assert.equal(res.errors.length, 0);
  assert.equal(res.puzzles.length, 30);
  for (const m of PUZZLE_MODES) {
    assert.equal(res.puzzles.filter(p => p.mode === m.id).length, 10);
  }
  assert.equal(res.puzzles.filter(p => p.side === 'p2').length, 15);
  assert.equal(res.puzzles.filter(p => p.hideFoeSets).length, 10);
});

test('normalizePuzzle rejects post-turn spoiler leak and missing puzzleTurn', () => {
  const leaked = makeMockPuzzle(0, 'ots_forced_win');
  leaked.replay.log += `\n|move|p1a: Iron Valiant|Encore|p2a: Kingambit\n|turn|${leaked.puzzleTurn + 1}`;
  const r1 = normalizePuzzle(leaked, 0);
  assert.equal(r1.ok, false);
  assert.match(r1.errors.join(' '), /leaks post-turn/i);

  const missingTurn = makeMockPuzzle(0, 'ots_forced_win');
  missingTurn.puzzleTurn = 99;
  const r2 = normalizePuzzle(missingTurn, 0);
  assert.equal(r2.ok, false);
  assert.match(r2.errors.join(' '), /missing \|turn\|99/i);
});

// ---------------------------------------------------------------- 6. UI2 helpers: Effective Speed, Lock It In grading, trimmed table, v2.5 followUp/humanAct/Tournament/Elo
test('computeEffectiveSpeed + formatSpeedBadge handle base/EV/IV/nature, stages, Scarf, Par, Proto/QD, weather, Tailwind', () => {
  // Zamazenta Jolly 168 Spe (base 138) -> 389
  const zama = computeEffectiveSpeed({baseSpe: 138, ev: 168, iv: 31, level: 100, nature: 'Jolly'});
  assert.equal(zama.rawSpe, 389);
  assert.equal(zama.effSpe, 389);
  assert.equal(formatSpeedBadge(zama), 'Spe 389');

  // Iron Valiant Timid 252 Spe (base 116) -> 364, with Quark Drive Spe -> 546
  const val = computeEffectiveSpeed({baseSpe: 116, ev: 252, iv: 31, level: 100, nature: 'Timid', ability: 'Quark Drive', protoQuarkSpe: 'QD'});
  assert.equal(val.rawSpe, 364);
  assert.equal(val.effSpe, 546);
  assert.equal(formatSpeedBadge(val), 'Spe 546 (QD)');

  // Gardevoir Modest 252 Spe (base 80) -> 259, Choice Scarf -> 388
  const garde = computeEffectiveSpeed({baseSpe: 80, ev: 252, iv: 31, level: 100, nature: 'Modest', item: 'Choice Scarf'});
  assert.equal(garde.rawSpe, 259);
  assert.equal(garde.effSpe, 388);
  assert.equal(formatSpeedBadge(garde), 'Spe 388');

  // Boosted +1 and paralyzed
  const boosted = computeEffectiveSpeed({storedSpe: 350, boost: 1});
  assert.equal(boosted.effSpe, 525);
  assert.equal(formatSpeedBadge(boosted), 'Spe 525 (+1)');

  const par = computeEffectiveSpeed({storedSpe: 350, status: 'par'});
  assert.equal(par.effSpe, 175);
  assert.equal(formatSpeedBadge(par), 'Spe 175 (PAR)');

  // Negative nature (Brave 0 IV 0 EV base 50 -> floor(105 * 0.9) = 94)
  const slow = computeEffectiveSpeed({baseSpe: 50, ev: 0, iv: 0, nature: 'Brave'});
  assert.equal(slow.effSpe, 94);

  // iv: null or iv: '' must default to 31 (never coerce to 0!)
  const nullIv = computeEffectiveSpeed({baseSpe: 100, ev: 252, iv: null, nature: 'Timid'});
  const emptyIv = computeEffectiveSpeed({baseSpe: 100, ev: 252, iv: '', nature: 'Timid'});
  const fullIv = computeEffectiveSpeed({baseSpe: 100, ev: 252, iv: 31, nature: 'Timid'});
  assert.equal(nullIv.effSpe, 328);
  assert.equal(emptyIv.effSpe, 328);
  assert.equal(nullIv.effSpe, fullIv.effSpe);

  // Swift Swim in Rain + Tailwind
  const rain = computeEffectiveSpeed({storedSpe: 250, ability: 'Swift Swim', weather: 'raindance', tailwind: true});
  assert.equal(rain.effSpe, 1000);
  assert.equal(formatSpeedBadge(rain), 'Spe 1000 (2x, TW)');

  // Quick Feet ignores paralysis halving and boosts 1.5x
  const qf = computeEffectiveSpeed({storedSpe: 200, ability: 'Quick Feet', status: 'par'});
  assert.equal(qf.effSpe, 300);
});

test('Lock It In / Best Line / Clean Win grading gives friendly amber verdict for >=80% vs >=95% best', () => {
  const actions = [
    {act: {kind: 'move', id: 'rapidspin', tera: true}, label: 'Rapid Spin + Tera', winPct: 99.3, regretPct: 0.0, isBest: true},
    {act: {kind: 'move', id: 'icespinner', tera: true}, label: 'Ice Spinner + Tera', winPct: 87.0, regretPct: 12.3},
    {act: {kind: 'move', id: 'rapidspin', tera: false}, label: 'Rapid Spin', winPct: 78.8, regretPct: 20.5, isTrap: true},
    {act: {kind: 'move', id: 'headlongrush', tera: false}, label: 'Headlong Rush', winPct: 9.8, regretPct: 89.5},
  ];

  // Lock It In: 87.0% vs 99.3% -> NOT a Blunder!
  const near = gradeAction({kind: 'move', id: 'icespinner', tera: true}, actions, null, {tier: 'Lock It In', mode: 'ots_forced_win'});
  assert.equal(near.tier, 'good');
  assert.equal(near.isLockInNearMiss, true);
  assert.equal(near.label, 'Good (87.0%) — can you lock in 99.3%?');

  // Same works for Best Line, Clean Win, and Crit-Proof
  const near2 = gradeAction({kind: 'move', id: 'icespinner', tera: true}, actions, null, {tier: 'Clean Win'});
  assert.equal(near2.tier, 'good');
  assert.equal(near2.isLockInNearMiss, true);

  const critProofActions = [
    {act: {kind: 'move', id: 'roost'}, label: 'Roost', winPct: 99.0, regretPct: 0.0, isBest: true},
    {act: {kind: 'move', id: 'uturn'}, label: 'U-turn', winPct: 84.0, regretPct: 15.0},
  ];
  const nearCrit = gradeAction({kind: 'move', id: 'uturn'}, critProofActions, null, {tier: 'Crit-Proof'});
  assert.equal(nearCrit.tier, 'good');
  assert.equal(nearCrit.isLockInNearMiss, true);
  assert.equal(nearCrit.label, 'Good (84.0%) — can you lock in 99.0%?');

  // Genuine miss (< 80%): still marked Blunder
  const trap = gradeAction({kind: 'move', id: 'rapidspin', tera: false}, actions, null, {tier: 'Lock It In', mode: 'ots_forced_win'});
  assert.equal(trap.tier, 'blunder');
  assert.equal(trap.isLockInNearMiss, false);

  // Best move still graded best
  const best = gradeAction({kind: 'move', id: 'rapidspin', tera: true}, actions, null, {tier: 'Lock It In'});
  assert.equal(best.tier, 'best');

  // Non-Lock-It-In puzzle where best < 95% (e.g. Save the Game): stays normal grading
  const saveActions = [
    {act: {kind: 'move', id: 'roar'}, label: 'Roar', winPct: 68.9, regretPct: 0.0, isBest: true},
    {act: {kind: 'move', id: 'bodypress'}, label: 'Body Press', winPct: 0.0, regretPct: 68.9, isTrap: true},
  ];
  assert.equal(gradeAction({kind: 'move', id: 'bodypress'}, saveActions, null, {tier: 'Save the Game'}).tier, 'blunder');
});

test('selectDisplayedActions trims to Best + top 1-2 Traps + user choice (deduplicated) and expands on showAll', () => {
  const actions = [
    {act: {kind: 'move', id: 'm1'}, label: 'M1', winPct: 99.0, regretPct: 0.0, isBest: true},
    {act: {kind: 'move', id: 'm2'}, label: 'M2', winPct: 75.0, regretPct: 24.0, isTrap: true},
    {act: {kind: 'move', id: 'm3'}, label: 'M3', winPct: 60.0, regretPct: 39.0, isTrap: true},
    {act: {kind: 'move', id: 'm4'}, label: 'M4', winPct: 50.0, regretPct: 49.0, isTrap: true},
    {act: {kind: 'move', id: 'm5'}, label: 'M5', winPct: 20.0, regretPct: 79.0},
    {act: {kind: 'move', id: 'm6'}, label: 'M6', winPct: 5.0, regretPct: 94.0},
  ];
  // User clicked M6 -> should display M1 (best), M2 (trap 1), M3 (trap 2), M6 (user), hiding M4 & M5
  const trimmed = selectDisplayedActions(actions, {kind: 'move', id: 'm6'}, {showAll: false});
  assert.deepEqual(trimmed.rows.map(r => r.action.label), ['M1', 'M2', 'M3', 'M6']);
  assert.deepEqual(trimmed.rows.map(r => r.idx), [0, 1, 2, 5]);
  assert.equal(trimmed.hiddenCount, 2);
  assert.equal(trimmed.totalCount, 6);

  // User clicked M2 (already a trap) -> deduplicated to 3 rows
  const dedup = selectDisplayedActions(actions, {kind: 'move', id: 'm2'}, {showAll: false});
  assert.deepEqual(dedup.rows.map(r => r.action.label), ['M1', 'M2', 'M3']);
  assert.equal(dedup.hiddenCount, 3);

  // showAll returns all 6
  const expanded = selectDisplayedActions(actions, {kind: 'move', id: 'm6'}, {showAll: true});
  assert.equal(expanded.rows.length, 6);
  assert.equal(expanded.hiddenCount, 2);
});

test('Existing puzzles/human_puzzles_sampler.json validates cleanly through updated normalizePack', () => {
  const samplerPath = path.join(repoRoot, 'puzzles', 'human_puzzles_sampler.json');
  const raw = JSON.parse(fs.readFileSync(samplerPath, 'utf8'));
  const res = normalizePack(raw);
  assert.equal(res.ok, true);
  assert.equal(res.errors.length, 0);
  assert.equal(res.puzzles.length, raw.puzzles.length);
  assert.equal(res.puzzles[0].id, 'HR_gen9ou-2672672061_t45_p1');
  assert.equal(res.puzzles[0].tier, 'Lock It In');
  // Check trimmed table works on multi-action Iron Valiant puzzle
  const iv = res.puzzles.find(p => p.id === 'A_g30344_t20_p1');
  assert.ok(iv);
  const disp = selectDisplayedActions(iv.actions, {kind: 'move', id: 'shadowball', tera: false});
  assert.equal(disp.rows[0].action.label, 'Calm Mind + Tera');
  assert.ok(disp.rows.length <= 4);
  assert.ok(disp.hiddenCount >= 1);
});

test('Synthetic v2.5 puzzle preserves followUp, humanAct/humanActLabel, isTournament, elo, oppElo & builds full solution+followUp line', () => {
  const base = makeMockPuzzle(0, 'ots_forced_win');
  const v25 = {
    ...base,
    id: 'v25_tour_moltres_t18_p1',
    tier: 'Lock It In',
    isTournament: true,
    elo: 1742,
    oppElo: 1718,
    humanAct: {kind: 'move', id: 'closecombat'},
    humanActLabel: 'Close Combat',
    actions: [
      {act: {kind: 'move', id: 'encore'}, label: 'Encore', winPct: 99.3, policyPct: 41.2, isBest: true, oppAct: {kind: 'move', id: 'swordsdance'}},
      {act: {kind: 'move', id: 'closecombat'}, label: 'Close Combat', winPct: 87.0, isTrap: true, oppAct: {kind: 'move', id: 'suckerpunch'}, line: [
        {turn: base.puzzleTurn, requestState: 'move', myAct: {kind: 'move', id: 'closecombat'}, oppAct: {kind: 'move', id: 'suckerpunch'}, seed: [1, 2, 3, 4], forced: []},
      ]},
      {act: {kind: 'switch', species: 'Great Tusk'}, label: 'Switch → Great Tusk', winPct: 12.0, oppAct: {kind: 'move', id: 'swordsdance'}},
    ],
    pv: [
      {turn: base.puzzleTurn, requestState: 'move', myAct: {kind: 'move', id: 'encore'}, oppAct: {kind: 'move', id: 'swordsdance'}, seed: [1, 2, 3, 4], forced: []},
    ],
    followUp: [
      {turn: base.puzzleTurn, requestState: 'switch', myAct: {kind: 'switch', species: 'Garganacl'}, oppAct: null, seed: [2, 3, 4, 5], forced: [], label: 'Follow-up switch'},
      {turn: base.puzzleTurn + 1, requestState: 'move', myAct: {kind: 'move', id: 'saltcure', tera: true}, oppAct: {kind: 'move', id: 'swordsdance'}, seed: [3, 4, 5, 6], forced: []},
    ],
  };

  const res = normalizePack({title: 'v2.5 Synthetic Pack', version: 'v2.5', puzzles: [v25]});
  assert.equal(res.ok, true);
  assert.equal(res.errors.length, 0);
  const pz = res.puzzles[0];
  assert.equal(pz.tier, 'Lock It In');
  assert.equal(pz.difficulty, 'Easy'); // preserved internally
  assert.equal(pz.isTournament, true);
  assert.equal(pz.elo, 1742);
  assert.equal(pz.oppElo, 1718);
  assert.equal(formatEloBadge(pz.elo), 'Elo 1742');
  assert.equal(pz.humanActLabel, 'Close Combat');
  assert.equal(pz.humanAct.id, 'closecombat');
  assert.equal(pz.followUp.length, 2);
  assert.equal(pz.followUp[0].requestState, 'switch');
  assert.equal(pz.followUp[1].myAct.tera, true);

  // buildSolutionLine appends followUp after pv
  const sol = buildSolutionLine(pz);
  assert.equal(sol.steps.length, 3);
  assert.equal(sol.followUpStartIdx, 1);
  assert.deepEqual(sol.steps.map(s => s.phase), ['pv', 'followUp', 'followUp']);

  // buildActionLine on best plays full solution+followUp; on trap plays refutation
  const bestLine = buildActionLine(pz.actions[0], pz);
  assert.equal(bestLine.steps.length, 3);
  assert.equal(bestLine.followUpStartIdx, 1);

  const trapLine = buildActionLine(pz.actions[1], pz);
  assert.equal(trapLine.steps.length, 1);
  assert.equal(trapLine.steps[0].phase, 'refutation');
  assert.equal(trapLine.steps[0].oppAct.id, 'suckerpunch');

  // Action with oppAct but no explicit line still produces a 1-step refutation
  const fallbackLine = buildActionLine(pz.actions[2], pz);
  assert.equal(fallbackLine.steps.length, 1);
  assert.equal(fallbackLine.steps[0].myAct.kind, 'switch');
  assert.equal(fallbackLine.steps[0].oppAct.id, 'swordsdance');
});

test('CTS hideFoeSets blocks unsolved Play refutation and reveals spoilerSets before stepping final PV turn', () => {
  const ctsRaw = makeMockPuzzle(0, 'cts_cover_all_sets');
  ctsRaw.actions[1].oppAct = {kind: 'move', id: 'suckerpunch'};
  ctsRaw.pv = [
    {turn: ctsRaw.puzzleTurn, requestState: 'move', myAct: {kind: 'move', id: 'encore'}, oppAct: {kind: 'move', id: 'suckerpunch'}, seed: [1, 2, 3, 4], forced: []},
  ];
  const ctsPz = normalizePuzzle(ctsRaw, 0).puzzle;
  assert.equal(ctsPz.hideFoeSets, true);

  // 1a. Unsolved CTS must NEVER expose Play refutation (even when matchedAction has oppAct)
  assert.equal(canPlayUnsolvedRefutation(ctsPz, {solved: false, stepIdx: 0}, ctsPz.actions[1]), false);
  // OTS allows unsolved Play refutation at step 0, blocks at stepIdx > 0
  const otsPz = {...ctsPz, hideFoeSets: false};
  assert.equal(canPlayUnsolvedRefutation(otsPz, {solved: false, stepIdx: 0}, ctsPz.actions[1]), true);
  assert.equal(canPlayUnsolvedRefutation(otsPz, {solved: false, stepIdx: 1}, ctsPz.actions[1]), false);
  assert.equal(canPlayUnsolvedRefutation(otsPz, {solved: true, stepIdx: 0}, ctsPz.actions[1]), false);

  // 1b. Final user step in CTS triggers spoilerSets merge before stepping; multi-step waits until final user step
  assert.equal(shouldRevealSpoilersBeforeStep(ctsPz, 0), true);
  assert.equal(shouldRevealSpoilersBeforeStep(otsPz, 0), false);
  const multiStepCts = {
    ...ctsPz,
    pv: [
      ctsPz.pv[0],
      {turn: ctsPz.puzzleTurn + 1, requestState: 'move', myAct: {kind: 'move', id: 'moonblast'}, oppAct: {kind: 'move', id: 'ironhead'}, seed: [2, 3, 4, 5], forced: []},
    ],
  };
  assert.equal(shouldRevealSpoilersBeforeStep(multiStepCts, 0), false);
  assert.equal(shouldRevealSpoilersBeforeStep(multiStepCts, 1), true);

  // Verify unseen foe move fails before mergeSpoilerSets and succeeds after mergeSpoilerSets
  const preMergeSets = [
    ctsPz.sets[0],
    [{name: 'Kingambit', species: 'Kingambit', item: '', ability: 'Supreme Overlord', moves: ['Tackle']}],
  ];
  const preReq = {active: [{moves: [{id: 'tackle', move: 'Tackle', pp: 35, maxpp: 35, disabled: false}]}]};
  assert.equal(resolveCanonicalAction(ctsPz.pv[0].oppAct, preReq, 0).ok, false);

  const postMergeSets = mergeSpoilerSets(preMergeSets, ctsPz.spoilerSets, 1);
  assert.ok(postMergeSets[1][0].moves.includes('Sucker Punch'));
  const postReq = {
    active: [{moves: postMergeSets[1][0].moves.map(m => ({id: m.toLowerCase().replace(/[^a-z0-9]/g, ''), move: m, pp: 8, maxpp: 8, disabled: false}))}],
  };
  const resolved = resolveCanonicalAction(ctsPz.pv[0].oppAct, postReq, 0);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.choice, 'move 1');
});

console.log(`\nALL ${passed} UNIT TESTS PASSED!`);
