// Pure puzzle logic (schema validation, canonical action resolution, grading, anti-spoiler guards).
// Kept free of DOM and @pkmn/sim imports so both the browser app and pure-Node unit tests share it directly.

export const PUZZLE_MODES = [
  {id: 'ots_forced_win', name: 'Forced Win (OTS)', short: 'Forced Win', desc: 'Open team sheets: find the unique line that forces a win without hax.'},
  {id: 'cts_cover_all_sets', name: 'Cover All Sets (CTS)', short: 'Cover All Sets', desc: 'Closed team sheets: find the line that wins across all plausible opponent sets.'},
  {id: 'play_to_outs', name: 'Play to Your Outs', short: 'Play to Outs', desc: 'Losing position: maximize your real-RNG survival and hax win equity.'},
];

export const MODE_IDS = new Set(PUZZLE_MODES.map(m => m.id));
export const DIFFICULTIES = ['Easy', 'Medium', 'Hard', 'Master'];

const PLUS_SPE_NATURES = new Set(['timid', 'hasty', 'jolly', 'naive']);
const MINUS_SPE_NATURES = new Set(['brave', 'relaxed', 'quiet', 'sassy']);
const HALF_SPE_ITEMS = new Set([
  'ironball', 'machobrace', 'powerbracer', 'powerbelt',
  'powerlens', 'powerband', 'poweranklet', 'powerweight',
]);
const LOCK_IN_TIERS = new Set(['lock it in', 'best line', 'clean win', 'crit-proof']);

export const toID = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const nameOf = ident => String(ident || '').replace(/^p\d[a-d]?: /, '');

// Compute effective Speed for OTS strip display (works for both active and bench mons,
// since @pkmn/sim getStat('spe') does not apply Choice Scarf or Paralysis on bench mons).
export function computeEffectiveSpeed({
  baseSpe = 0,
  storedSpe = null,
  ev = 0,
  iv = 31,
  level = 100,
  nature = '',
  boost = 0,
  item = '',
  ability = '',
  status = '',
  protoQuarkSpe = false,
  tailwind = false,
  weather = '',
  terrain = '',
  unburdenActive = false,
} = {}) {
  let rawSpe;
  if (typeof storedSpe === 'number' && Number.isFinite(storedSpe) && storedSpe > 0) {
    rawSpe = Math.floor(storedSpe);
  } else {
    const base = Math.max(1, Number(baseSpe) || 0);
    const evNum = Math.max(0, Math.min(252, Number(ev) || 0));
    const ivRaw = (iv !== null && iv !== '' && Number.isFinite(Number(iv))) ? Number(iv) : 31;
    const ivNum = Math.max(0, Math.min(31, ivRaw));
    const lvl = Math.max(1, Math.min(100, Number(level) || 100));
    rawSpe = Math.floor(((2 * base + ivNum + Math.floor(evNum / 4)) * lvl) / 100) + 5;
    const natId = toID(nature);
    if (PLUS_SPE_NATURES.has(natId)) rawSpe = Math.floor(rawSpe * 1.1);
    else if (MINUS_SPE_NATURES.has(natId)) rawSpe = Math.floor(rawSpe * 0.9);
  }

  const stage = Math.max(-6, Math.min(6, Math.trunc(Number(boost) || 0)));
  let effSpe = rawSpe;
  if (stage > 0) effSpe = Math.floor((effSpe * (2 + stage)) / 2);
  else if (stage < 0) effSpe = Math.floor((effSpe * 2) / (2 - stage));

  const tags = [];
  if (stage !== 0) tags.push((stage > 0 ? '+' : '') + stage);

  const itemId = toID(item);
  const abilId = toID(ability);
  const statusId = toID(status);
  const weatherId = toID(weather);
  const terrainId = toID(terrain);

  if (protoQuarkSpe) {
    effSpe = Math.floor(effSpe * 1.5);
    const tag = typeof protoQuarkSpe === 'string' && protoQuarkSpe.trim()
      ? protoQuarkSpe.trim()
      : abilId === 'quarkdrive' ? 'QD' : abilId === 'protosynthesis' ? 'Proto' : 'Boost';
    tags.push(tag);
  }
  if (itemId === 'choicescarf') {
    effSpe = Math.floor(effSpe * 1.5);
  } else if (HALF_SPE_ITEMS.has(itemId)) {
    effSpe = Math.floor(effSpe * 0.5);
  }

  if (abilId === 'quickfeet' && statusId) {
    effSpe = Math.floor(effSpe * 1.5);
    tags.push('QF');
  }
  if (
    (abilId === 'swiftswim' && (weatherId === 'raindance' || weatherId === 'primordialsea')) ||
    (abilId === 'chlorophyll' && (weatherId === 'sunnyday' || weatherId === 'desolateland')) ||
    (abilId === 'sandrush' && weatherId === 'sandstorm') ||
    (abilId === 'slushrush' && (weatherId === 'snow' || weatherId === 'snowscape' || weatherId === 'hail')) ||
    (abilId === 'surgesurfer' && terrainId === 'electricterrain')
  ) {
    effSpe *= 2;
    tags.push('2x');
  }
  if (abilId === 'unburden' && unburdenActive) {
    effSpe *= 2;
    tags.push('Unb');
  }
  if (tailwind) {
    effSpe *= 2;
    tags.push('TW');
  }
  if (statusId === 'par' && abilId !== 'quickfeet') {
    effSpe = Math.floor(effSpe * 0.5);
    tags.push('PAR');
  }

  return {rawSpe, effSpe, boost: stage, tags};
}

export function formatSpeedBadge(speedInfo) {
  if (!speedInfo || !Number.isFinite(speedInfo.effSpe)) return '';
  const suffix = speedInfo.tags?.length ? ` (${speedInfo.tags.join(', ')})` : '';
  return `Spe ${speedInfo.effSpe}${suffix}`;
}

export function formatEloBadge(elo) {
  if (typeof elo === 'number' && Number.isFinite(elo) && elo > 0) return `Elo ${Math.round(elo)}`;
  if (typeof elo === 'string' && elo.trim()) {
    const s = elo.trim();
    return /^elo\b/i.test(s) ? s : `Elo ${s}`;
  }
  return '';
}

function normalizePct(pctVal, probVal) {
  if (typeof pctVal === 'number' && Number.isFinite(pctVal)) return pctVal;
  if (typeof probVal === 'number' && Number.isFinite(probVal)) return probVal <= 1 ? probVal * 100 : probVal;
  return null;
}

export function normalizeCanonicalAction(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw.act || raw.action || raw;
  const kind = a.kind === 'switch' ? 'switch' : a.kind === 'move' ? 'move' : (a.species && !a.id && !a.move ? 'switch' : 'move');
  if (kind === 'move') {
    const id = toID(a.id || a.move || a.name);
    if (!id) return null;
    const gimmick = a.gimmick ? String(a.gimmick) : a.tera ? 'terastallize' : a.mega ? 'mega' : a.dynamax ? 'dynamax' : a.zmove ? 'zmove' : '';
    const out = {kind: 'move', id, tera: gimmick === 'terastallize'};
    if (gimmick) out.gimmick = gimmick;
    if (a.name) out.name = String(a.name);
    if (Number.isInteger(a.target)) out.target = a.target;
    return out;
  }
  const species = String(a.species || a.name || '').trim();
  if (!species) return null;
  const out = {kind: 'switch', species};
  if (a.name) out.name = String(a.name);
  return out;
}

export function formatCanonicalAction(raw) {
  const a = normalizeCanonicalAction(raw);
  if (!a) return '?';
  if (a.kind === 'switch') return `Switch → ${a.name || a.species}`;
  const base = a.name || a.id;
  const extra = a.tera || a.gimmick === 'terastallize' ? ' + Tera'
    : a.gimmick ? ' + ' + a.gimmick : '';
  return base + extra;
}

export function canonicalActionsMatch(aRaw, bRaw) {
  const a = normalizeCanonicalAction(aRaw);
  const b = normalizeCanonicalAction(bRaw);
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'move') {
    if (a.id !== b.id) return false;
    const ga = a.gimmick || (a.tera ? 'terastallize' : '');
    const gb = b.gimmick || (b.tera ? 'terastallize' : '');
    return ga === gb;
  }
  const aIds = new Set([toID(a.species), toID(a.name)].filter(Boolean));
  const bIds = new Set([toID(b.species), toID(b.name)].filter(Boolean));
  for (const id of aIds) if (bIds.has(id)) return true;
  return false;
}

// Resolve a canonical action dynamically against pos.battle.sides[si].activeRequest (never trusting raw switch indices).
export function resolveCanonicalAction(rawAct, req, place = 0) {
  const act = normalizeCanonicalAction(rawAct);
  if (!act) return {ok: false, error: 'Invalid canonical action'};
  if (!req || req.wait) return {ok: false, error: 'Side has no active request'};

  if (act.kind === 'move') {
    const slot = req.active?.[place];
    if (!slot || !Array.isArray(slot.moves)) return {ok: false, error: 'No active move choices'};
    const idx = slot.moves.findIndex(m => toID(m.id || m.move) === act.id);
    if (idx < 0) return {ok: false, error: `Move "${act.name || act.id}" not found in active request`};
    const m = slot.moves[idx];
    if (m.disabled || m.pp === 0) return {ok: false, error: `Move "${m.move || act.id}" is disabled or out of PP`};
    const gimmick = act.gimmick || (act.tera ? 'terastallize' : '');
    if (gimmick === 'terastallize' && !slot.canTerastallize) {
      return {ok: false, error: 'Terastallize is not available for this active Pokémon'};
    }
    const basePick = `move ${idx + 1}` + (Number.isInteger(act.target) ? ` ${act.target}` : '');
    const choice = gimmick ? `${basePick} ${gimmick}` : basePick;
    return {ok: true, choice, pick: basePick, gimmick, index: idx + 1, label: m.move + (gimmick === 'terastallize' ? ' + Tera' : '')};
  }

  // Switch resolution: match against req.side.pokemon by exact nickname or species ID, preferring bench non-fainted mons.
  const team = req.side?.pokemon;
  if (!Array.isArray(team) || !team.length) return {ok: false, error: 'No side team in request'};
  const wantSpecies = toID(act.species);
  const wantName = toID(act.name || act.species);
  const isLegal = p => !p.active && !/fnt/.test(String(p.condition || ''));
  const matches = p => {
    const detSpecies = String(p.details || '').split(',')[0];
    const pSpecId = toID(detSpecies);
    const pNameId = toID(nameOf(p.ident));
    return pSpecId === wantSpecies || pNameId === wantName || pSpecId === wantName || pNameId === wantSpecies;
  };
  let idx = team.findIndex(p => isLegal(p) && matches(p));
  if (idx < 0) {
    // Fallback: base-species match (e.g. Ogerpon-Wellspring-Tera -> Ogerpon-Wellspring)
    idx = team.findIndex(p => {
      if (!isLegal(p)) return false;
      const pSpecId = toID(String(p.details || '').split(',')[0]);
      return pSpecId.startsWith(wantSpecies) || wantSpecies.startsWith(pSpecId);
    });
  }
  if (idx < 0) return {ok: false, error: `Legal switch target "${act.species}" not found in active request`};
  const targetMon = team[idx];
  const pick = `switch ${idx + 1}`;
  return {ok: true, choice: pick, pick, gimmick: '', index: idx + 1, label: `Switch → ${nameOf(targetMon.ident)}`};
}

// Convert a Showdown picker choice ('move 2', 'terastallize' | 'switch 4') to a canonical action via activeRequest.
export function choiceToCanonical(pick, gimmick, req, place = 0) {
  if (!pick || !req) return null;
  const [kind, nStr] = String(pick).trim().split(/\s+/);
  const n = +nStr;
  if (!Number.isInteger(n) || n < 1) return null;
  if (kind === 'move') {
    const m = req.active?.[place]?.moves?.[n - 1];
    if (!m) return null;
    const g = gimmick || '';
    const out = {kind: 'move', id: toID(m.id || m.move), name: m.move, tera: g === 'terastallize'};
    if (g) out.gimmick = g;
    return out;
  }
  if (kind === 'switch') {
    const p = req.side?.pokemon?.[n - 1];
    if (!p) return null;
    const species = String(p.details || '').split(',')[0].trim();
    return {kind: 'switch', species, name: nameOf(p.ident)};
  }
  return null;
}

// Grade a user's canonical action against the evaluated actions list (or an expected PV action).
// Thresholds: Best <= 2.0% regret, Good <= 8.0% regret, Blunder > 8.0% regret.
// Friendlier Lock It In / Best Line / Clean Win grading: when best >= 95% and the clicked move
// still wins >= 80%, classify as 'good' (amber/info) instead of 'blunder'.
export function gradeAction(userCanonical, actions, expectedAct = null, opts = {}) {
  const user = normalizeCanonicalAction(userCanonical);
  const list = Array.isArray(actions) ? actions : [];
  if (list.length) {
    const bestWinPct = Math.max(...list.map(a => a.winPct));
    const bestAction = list.find(a => a.winPct === bestWinPct) || list[0];
    const matched = user ? list.find(a => canonicalActionsMatch(user, a.act)) : null;
    const winPct = matched ? matched.winPct : 0;
    const regretPct = matched
      ? (typeof matched.regretPct === 'number' && Number.isFinite(matched.regretPct) ? matched.regretPct : Math.max(0, bestWinPct - matched.winPct))
      : 100;
    const roundedRegret = Math.round(regretPct * 10) / 10;
    const tierKey = String(opts?.tier || '').trim().toLowerCase();
    const isLockInContext = LOCK_IN_TIERS.has(tierKey) || (!tierKey && opts?.mode === 'ots_forced_win');
    if (regretPct <= 2.0) {
      return {tier: 'best', label: 'Best move', isLockInNearMiss: false, regretPct: roundedRegret, winPct, bestWinPct, matchedAction: matched || null, bestAction};
    }
    if (isLockInContext && matched && bestWinPct >= 95.0 && winPct >= 80.0) {
      return {
        tier: 'good',
        label: `Good (${winPct.toFixed(1)}%) — can you lock in ${bestWinPct.toFixed(1)}%?`,
        isLockInNearMiss: true,
        regretPct: roundedRegret,
        winPct,
        bestWinPct,
        matchedAction: matched,
        bestAction,
      };
    }
    const tier = regretPct <= 8.0 ? 'good' : 'blunder';
    const label = tier === 'good' ? 'Good (inaccuracy)' : 'Blunder';
    return {tier, label, isLockInNearMiss: false, regretPct: roundedRegret, winPct, bestWinPct, matchedAction: matched || null, bestAction};
  }
  if (expectedAct) {
    const ok = !!user && canonicalActionsMatch(user, expectedAct);
    return {
      tier: ok ? 'best' : 'blunder',
      label: ok ? 'Best move' : 'Blunder',
      isLockInNearMiss: false,
      regretPct: ok ? 0 : 100,
      winPct: ok ? 100 : 0,
      bestWinPct: 100,
      matchedAction: null,
      bestAction: {act: normalizeCanonicalAction(expectedAct), label: formatCanonicalAction(expectedAct), winPct: 100, regretPct: 0},
    };
  }
  return {tier: 'blunder', label: 'Unknown', isLockInNearMiss: false, regretPct: 100, winPct: 0, bestWinPct: 0, matchedAction: null, bestAction: null};
}

// Trim revealed move table by default to: Best move(s) + top 1-2 Trap moves (or runner-ups) + user's clicked move.
export function selectDisplayedActions(actions, userChoice = null, {showAll = false, maxTraps = 2} = {}) {
  const list = Array.isArray(actions) ? actions : [];
  const totalCount = list.length;
  if (!totalCount) return {rows: [], hiddenCount: 0, trimmedCount: 0, totalCount: 0};

  const keep = new Set();
  list.forEach((a, i) => {
    if (a.isBest || a.regretPct <= 2.0) keep.add(i);
  });
  if (!keep.size) keep.add(0);

  let trapsAdded = 0;
  for (let i = 0; i < list.length && trapsAdded < maxTraps; i++) {
    if (!keep.has(i) && list[i].isTrap) {
      keep.add(i);
      trapsAdded++;
    }
  }
  if (trapsAdded === 0) {
    for (let i = 0; i < list.length && trapsAdded < Math.min(maxTraps, 2); i++) {
      if (!keep.has(i)) {
        keep.add(i);
        trapsAdded++;
      }
    }
  }

  if (userChoice) {
    const mineIdx = list.findIndex(a => canonicalActionsMatch(userChoice, a.act));
    if (mineIdx >= 0) keep.add(mineIdx);
  }

  const trimmedCount = keep.size;
  const rows = showAll
    ? list.map((action, idx) => ({action, idx}))
    : [...keep].sort((a, b) => a - b).map(idx => ({action: list[idx], idx}));
  const hiddenCount = Math.max(0, totalCount - trimmedCount);
  return {rows, hiddenCount, trimmedCount, totalCount};
}

// Build full playback steps for a puzzle's solution line: pv followed by optional followUp turns.
export function buildSolutionLine(pz) {
  if (!pz) return {steps: [], followUpStartIdx: -1};
  let basePv = Array.isArray(pz.pv) && pz.pv.length ? pz.pv : [];
  if (!basePv.length) {
    const best = (pz.actions || []).find(a => a.isBest) || pz.actions?.[0];
    if (best?.line?.length) basePv = best.line;
    else if (best?.oppAct) {
      basePv = [{turn: pz.puzzleTurn, requestState: 'move', myAct: best.act, oppAct: best.oppAct, seed: [11, 22, 33, 44], forced: []}];
    }
  }
  const followUp = Array.isArray(pz.followUp) ? pz.followUp : [];
  const steps = [
    ...basePv.map(s => ({...s, phase: 'pv'})),
    ...followUp.map(s => ({...s, phase: 'followUp'})),
  ];
  const followUpStartIdx = followUp.length ? basePv.length : -1;
  return {steps, followUpStartIdx};
}

// Build playback steps for any evaluated action row (best plays full solution+followUp; trap/other plays line/oppAct refutation).
export function buildActionLine(actRow, pz) {
  if (!actRow || !pz) return {steps: [], followUpStartIdx: -1};
  if (actRow.isBest && ((pz.pv?.length || 0) > 0 || (pz.followUp?.length || 0) > 0)) {
    return buildSolutionLine(pz);
  }
  if (Array.isArray(actRow.line) && actRow.line.length) {
    return {steps: actRow.line.map(s => ({...s, phase: 'refutation'})), followUpStartIdx: -1};
  }
  if (actRow.oppAct) {
    return {
      steps: [{
        turn: pz.puzzleTurn,
        requestState: 'move',
        myAct: actRow.act,
        oppAct: actRow.oppAct,
        seed: [11, 22, 33, 44],
        forced: [],
        phase: 'refutation',
      }],
      followUpStartIdx: -1,
    };
  }
  return {steps: [], followUpStartIdx: -1};
}

// Guard unsolved refutation playback: only allow on OTS (!hideFoeSets) at step 0 so CTS never leaks hidden foe moves.
export function canPlayUnsolvedRefutation(pz, ps, matchedAction) {
  if (!pz || !ps || ps.solved || pz.hideFoeSets) return false;
  if ((ps.stepIdx || 0) !== 0) return false;
  if (!matchedAction) return false;
  return buildActionLine(matchedAction, pz).steps.length > 0;
}

// In CTS mode, merge spoilerSets right before stepping the final user PV turn so hidden foe oppAct resolves cleanly.
export function shouldRevealSpoilersBeforeStep(pz, stepIdx = 0) {
  if (!pz || !pz.hideFoeSets || !pz.spoilerSets) return false;
  const pv = Array.isArray(pz.pv) ? pz.pv : [];
  return !pv.slice(stepIdx + 1).some(s => !!s?.myAct);
}

// Strict anti-spoiler guard state derived from current puzzle state.
export function getAntiSpoilerState(puzzleState) {
  if (!puzzleState || puzzleState.solved) {
    return {
      active: false,
      hideOppPicker: false,
      hideFoeCalcs: false,
      hideFoeTooltips: false,
      lockFoeTeams: false,
      lockEdit: false,
      lockDice: false,
    };
  }
  const hideFoe = !!puzzleState.puzzle?.hideFoeSets;
  return {
    active: true,
    hideOppPicker: true,
    hideFoeCalcs: hideFoe,
    hideFoeTooltips: hideFoe,
    lockFoeTeams: hideFoe,
    lockEdit: true,
    lockDice: true,
  };
}

// Merge spoilerSets into [p1Sets, p2Sets] after solve without breaking structure.
// Accepts either a 2-element [p1, p2] array or a single-side array for foeSide.
export function mergeSpoilerSets(currentSets, spoilerSets, foeSide) {
  if (!Array.isArray(currentSets) || currentSets.length !== 2 || !Array.isArray(spoilerSets)) return currentSets;
  const next = currentSets.map(side => side.map(s => ({...s})));
  const applySide = (si, incoming) => {
    if (!Array.isArray(incoming)) return;
    next[si] = next[si].map((cur, k) => {
      const s = incoming.find(x => x && cur && x.name && x.name === cur.name) || incoming[k];
      if (!s || typeof s !== 'object') return cur;
      const merged = {...cur, ...s, pasted: true};
      if (Array.isArray(s.moves)) merged.fixed = {moves: s.moves.filter(Boolean), item: true, ability: true, tera: true};
      return merged;
    });
  };
  if (spoilerSets.length === 2 && (Array.isArray(spoilerSets[0]) || Array.isArray(spoilerSets[1]))) {
    applySide(0, spoilerSets[0]);
    applySide(1, spoilerSets[1]);
  } else {
    applySide(foeSide, spoilerSets);
  }
  return next;
}

function normalizeStep(step, defaultTurn) {
  return {
    turn: Number.isInteger(step?.turn) ? step.turn : defaultTurn,
    requestState: step?.requestState === 'switch' ? 'switch' : 'move',
    myAct: step?.myAct ? normalizeCanonicalAction(step.myAct) : null,
    oppAct: step?.oppAct ? normalizeCanonicalAction(step.oppAct) : null,
    seed: Array.isArray(step?.seed) && step.seed.length === 4 ? step.seed.map(Number) : [1, 2, 3, 4],
    forced: Array.isArray(step?.forced) ? step.forced.filter(f => f && typeof f.key === 'string' && f.value !== undefined) : [],
    ...(step?.label ? {label: String(step.label)} : {}),
    ...(Array.isArray(step?.actions) ? {
      actions: step.actions.map(a => {
        const act = normalizeCanonicalAction(a);
        const winPct = normalizePct(a?.winPct, a?.pWin ?? a?.winProb);
        return act && winPct !== null ? {act, label: a.label || formatCanonicalAction(act), winPct: Math.round(winPct * 10) / 10, ...(typeof a.regretPct === 'number' ? {regretPct: a.regretPct} : {})} : null;
      }).filter(Boolean),
    } : {}),
  };
}

function normalizeEloValue(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return Math.round(v);
  if (typeof v === 'string' && v.trim()) return v.trim();
  return null;
}

// Normalize and validate a single puzzle entry.
export function normalizePuzzle(raw, idx = 0) {
  const errors = [];
  if (!raw || typeof raw !== 'object') return {ok: false, errors: [`Puzzle #${idx + 1}: not an object`]};
  const id = String(raw.id || `pz-${idx + 1}`);
  const mode = MODE_IDS.has(raw.mode) ? raw.mode : 'ots_forced_win';
  if (raw.mode && !MODE_IDS.has(raw.mode)) errors.push(`${id}: unknown mode "${raw.mode}"`);
  const side = raw.side === 'p2' ? 'p2' : 'p1';
  const mySide = side === 'p2' ? 1 : 0;
  const puzzleTurn = Number.isInteger(raw.puzzleTurn) && raw.puzzleTurn >= 1 ? raw.puzzleTurn : null;
  if (!puzzleTurn) errors.push(`${id}: invalid puzzleTurn`);

  const rep = raw.replay;
  if (!rep || typeof rep !== 'object' || typeof rep.log !== 'string' || !rep.log.trim()) {
    errors.push(`${id}: missing replay.log`);
  } else if (puzzleTurn) {
    const lines = rep.log.split(/\r?\n/);
    const hasTurn = lines.some(l => l.trim() === `|turn|${puzzleTurn}`);
    const hasNext = lines.some(l => l.trim() === `|turn|${puzzleTurn + 1}`);
    if (!hasTurn) errors.push(`${id}: replay.log missing |turn|${puzzleTurn}`);
    if (hasNext) errors.push(`${id}: replay.log leaks post-turn lines (contains |turn|${puzzleTurn + 1})`);
  }

  const sets = Array.isArray(raw.sets) && raw.sets.length === 2 ? raw.sets : null;
  if (!sets) errors.push(`${id}: sets must be a 2-element [p1Sets, p2Sets] array`);

  const rawActions = Array.isArray(raw.actions) ? raw.actions : [];
  const actions = [];
  for (const a of rawActions) {
    const act = normalizeCanonicalAction(a);
    const winPct = normalizePct(a?.winPct, a?.pWin ?? a?.winProb);
    if (!act || winPct === null) continue;
    const minWinPct = normalizePct(a?.minWinPct, a?.pWinMin);
    const policyPct = normalizePct(a?.policyPct, a?.pi ?? a?.prior);
    const oppAct = a?.oppAct ? normalizeCanonicalAction(a.oppAct) : null;
    const line = Array.isArray(a?.line) ? a.line.map(step => normalizeStep(step, puzzleTurn)) : null;
    actions.push({
      act,
      label: a.label ? String(a.label) : formatCanonicalAction(act),
      winPct: Math.round(winPct * 10) / 10,
      ...(minWinPct !== null ? {minWinPct: Math.round(minWinPct * 10) / 10} : {}),
      ...(typeof a.regretPct === 'number' && Number.isFinite(a.regretPct) ? {regretPct: Math.round(a.regretPct * 10) / 10} : {}),
      ...(policyPct !== null ? {policyPct: Math.round(policyPct * 10) / 10} : {}),
      ...(oppAct ? {oppAct} : {}),
      ...(line?.length ? {line} : {}),
      ...(a.isBest ? {isBest: true} : {}),
      ...(a.isTrap ? {isTrap: true} : {}),
    });
  }
  if (!actions.length) errors.push(`${id}: must include at least one valid canonical action`);
  else {
    actions.sort((a, b) => b.winPct - a.winPct);
    const best = actions[0].winPct;
    for (const a of actions) {
      if (a.regretPct === undefined) a.regretPct = Math.round(Math.max(0, best - a.winPct) * 10) / 10;
    }
  }

  const pv = Array.isArray(raw.pv) ? raw.pv.map(step => normalizeStep(step, puzzleTurn)) : [];
  const followUp = Array.isArray(raw.followUp) ? raw.followUp.map(step => normalizeStep(step, puzzleTurn)) : [];

  const difficulty = DIFFICULTIES.includes(raw.difficulty) ? raw.difficulty : 'Medium';
  const tier = String(raw.tier || '').trim();
  const themes = Array.isArray(raw.themes) ? raw.themes.map(String).filter(Boolean) : [];
  const hideFoeSets = typeof raw.hideFoeSets === 'boolean' ? raw.hideFoeSets : mode === 'cts_cover_all_sets';
  const humanAct = raw.humanAct ? normalizeCanonicalAction(raw.humanAct) : null;
  const humanActLabel = raw.humanActLabel ? String(raw.humanActLabel).trim() : (humanAct ? formatCanonicalAction(humanAct) : '');
  const isTournament = Boolean(raw.isTournament);
  const elo = normalizeEloValue(raw.elo);
  const oppElo = normalizeEloValue(raw.oppElo);

  if (errors.length) return {ok: false, errors};
  return {
    ok: true,
    errors: [],
    puzzle: {
      id,
      mode,
      tier,
      themes,
      difficulty,
      isTournament,
      ...(elo !== null ? {elo} : {}),
      ...(oppElo !== null ? {oppElo} : {}),
      title: String(raw.title || '').trim(),
      prompt: String(raw.prompt || '').trim(),
      side,
      mySide,
      puzzleTurn,
      hideFoeSets,
      replay: {
        id: String(rep.id || id),
        format: String(rep.format || '[Gen 9] OU'),
        formatid: String(rep.formatid || 'gen9ou'),
        players: Array.isArray(rep.players) && rep.players.length === 2 ? rep.players.map(String) : (side === 'p2' ? ['Opponent', 'You'] : ['You', 'Opponent']),
        log: rep.log,
      },
      sets,
      spoilerSets: raw.spoilerSets || null,
      actions,
      pv,
      followUp,
      ...(humanAct ? {humanAct} : {}),
      ...(humanActLabel ? {humanActLabel} : {}),
      worldBreakdown: Array.isArray(raw.worldBreakdown) ? raw.worldBreakdown : null,
      mcStats: raw.mcStats && typeof raw.mcStats === 'object' ? raw.mcStats : null,
      explanation: String(raw.explanation || raw.note || '').trim(),
    },
  };
}

// Validate and normalize a full JSON pack ({puzzles: [...]} or bare array).
export function normalizePack(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.puzzles) ? raw.puzzles : null;
  if (!list) return {ok: false, title: '', version: '', puzzles: [], errors: ['Expected a JSON array or an object with a "puzzles" array.']};
  const puzzles = [], errors = [];
  list.forEach((item, i) => {
    const res = normalizePuzzle(item, i);
    if (res.ok) puzzles.push(res.puzzle);
    else errors.push(...res.errors);
  });
  return {
    ok: puzzles.length > 0,
    title: String(raw?.title || raw?.name || 'Endgame Puzzles').trim(),
    version: String(raw?.version || '').trim(),
    puzzles,
    errors,
  };
}
