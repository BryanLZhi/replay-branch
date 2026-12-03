// Pure-Node unit tests for Gen 1-9 sleep-turn mapping and Endgame Puzzle Mode.
// Runs with zero external dependencies (no @pkmn/sim or node_modules required):
//   taskset -c 15 nice -n 19 node source/test/puzzles-unit.mjs
import assert from 'node:assert/strict';
import {
  sleepTurnRange, sleepTurnsToTime, sleepTimeToTurns,
  sleepTurnOptions, formatSleepRollOption, formatSleepSummary,
} from '../engine/sleep.mjs';
import {
  normalizePack, normalizePuzzle, resolveCanonicalAction, choiceToCanonical,
  canonicalActionsMatch, gradeAction, getAntiSpoilerState, mergeSpoilerSets,
  PUZZLE_MODES, DIFFICULTIES,
} from '../app/puzzle-logic.js';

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

console.log(`\nALL ${passed} UNIT TESTS PASSED!`);
