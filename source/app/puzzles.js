// Endgame Puzzle Mode: static JSON pack + local JSON file loader, mode tabs, ephemeral loading
// (never calls save() to localStorage), strict anti-spoiler guards while unsolved, compact OTS
// speed/item/Tera strip, interactive multi-step PV + follow-up playback, and post-solve breakdown.
import {S, E, $id, esc, pid, clearPicks} from './state.js';
import {addNode, compute, deleteNode, isReplayPos, replayTurn, replayTurnPos} from './study.js';
import {go, renderPanels} from './navigation.js';
import {setViewpoint} from './viewer.js';
import {loadText, showPage} from './load.js';
import {renderChapterBar} from './chapters.js';
import {
  PUZZLE_MODES, normalizePack, resolveCanonicalAction, choiceToCanonical,
  canonicalActionsMatch, formatCanonicalAction, gradeAction, getAntiSpoilerState,
  mergeSpoilerSets, computeEffectiveSpeed, formatSpeedBadge, formatEloBadge,
  selectDisplayedActions, buildSolutionLine, buildActionLine,
  canPlayUnsolvedRefutation, shouldRevealSpoilersBeforeStep,
} from './puzzle-logic.js';

const DEFAULT_PACK_URL = 'puzzles/human_puzzles_sampler.json';

let pack = null;            // {title, version, puzzles, source}
let packTried = false;      // whether default pack fetch has been attempted
let packErr = '';
let selectedMode = PUZZLE_MODES[0].id;
const progress = new Map(); // puzzle.id -> 'solved' | 'revealed' (in-memory only, never localStorage)
let playbackTimer = null;

export const puzzleGuard = () => getAntiSpoilerState(S.puzzle);

function clearPlaybackTimer() {
  if (playbackTimer) {
    clearTimeout(playbackTimer);
    playbackTimer = null;
  }
}

function stopPlayback() {
  clearPlaybackTimer();
  if (S.puzzle?.playback) S.puzzle.playback.playing = false;
}

export function exitPuzzle() {
  stopPlayback();
  if (!S.puzzle) return;
  S.puzzle = null;
  S.ephemeral = false;
  setViewpoint(false);
  const bar = $id('puzzleBar');
  if (bar) { bar.hidden = true; bar.innerHTML = ''; }
  const sec = $id('puzzleSec');
  if (sec) { sec.hidden = true; sec.innerHTML = ''; }
  updateHeaderButtons();
}

function updateHeaderButtons() {
  const inPuzzle = !!S.puzzle;
  document.body?.classList?.toggle('rb-in-puzzle', inPuzzle);
  const load = $id('btnLoad');
  const share = $id('btnShare');
  const add = $id('btnAddStudy');
  if (load) load.hidden = inPuzzle;
  if (share) share.hidden = inPuzzle;
  if (add) add.hidden = inPuzzle;
  const title = $id('rbTitle');
  const study = $id('studySec');
  if (title) title.hidden = inPuzzle;
  if (study) study.hidden = inPuzzle;
}

// ---------------------------------------------------------------- pack loading
export async function ensureDefaultPack() {
  if (packTried) return pack;
  packTried = true;
  try {
    const r = await fetch(DEFAULT_PACK_URL);
    if (!r.ok) return null;
    const raw = await r.json();
    loadPackData(raw, DEFAULT_PACK_URL);
  } catch {
    // No static pack bundled yet — user can load any JSON file via picker or drag-and-drop.
  }
  return pack;
}

export function loadPackData(raw, source = 'Loaded JSON') {
  const res = normalizePack(raw);
  if (!res.ok) {
    packErr = res.errors.slice(0, 3).join(' · ') || 'Invalid puzzle pack JSON.';
    renderLandingPuzzles();
    renderPuzzleBar();
    return false;
  }
  packErr = res.errors.length ? `Skipped ${res.errors.length} invalid entr${res.errors.length === 1 ? 'y' : 'ies'}.` : '';
  pack = {title: res.title, version: res.version, puzzles: res.puzzles, source};
  // Pick the first mode that has puzzles if the currently selected tab is empty.
  if (!puzzlesInMode(selectedMode).length) {
    const first = PUZZLE_MODES.find(m => puzzlesInMode(m.id).length);
    if (first) selectedMode = first.id;
  }
  renderLandingPuzzles();
  renderPuzzleBar();
  return true;
}

async function handlePackFile(file) {
  if (!file) return;
  try {
    const raw = JSON.parse(await file.text());
    const ok = loadPackData(raw, file.name);
    if (ok && S.puzzle) {
      const list = puzzlesInMode(selectedMode);
      if (list.length) openPuzzle(list[0]);
    }
  } catch (e) {
    packErr = `Could not read "${file.name}": ${e.message || e}`;
    renderLandingPuzzles();
    renderPuzzleBar();
  }
}

const puzzlesInMode = modeId => (pack?.puzzles || []).filter(p => p.mode === modeId);
const modeMeta = modeId => PUZZLE_MODES.find(m => m.id === modeId) || PUZZLE_MODES[0];

function tierClass(tier) {
  const t = String(tier || '').trim().toLowerCase();
  if (t === 'clean win') return 't-clean';
  if (t === 'lock it in' || t === 'best line' || t === 'crit-proof') return 't-lock';
  if (t === 'save the game') return 't-save';
  return 't-other';
}

function diffClass(diff) {
  const d = String(diff || '').trim().toLowerCase();
  if (d === 'hard' || d === 'master') return 'd-hard';
  if (d === 'easy') return 'd-easy';
  return 'd-med';
}

// Render Hard/Easy testing badge + meaningful tier + Tournament/Elo metadata badges.
function puzzleMetaBadgesHTML(pz) {
  const out = [];
  if (pz.difficulty) {
    out.push(`<span class="rb-pz-badge diff ${diffClass(pz.difficulty)}">${esc(pz.difficulty)}</span>`);
  }
  if (pz.tier && String(pz.tier).trim().toLowerCase() !== 'v3') {
    out.push(`<span class="rb-pz-badge tier ${tierClass(pz.tier)}">${esc(pz.tier)}</span>`);
  }
  if (pz.isTournament) {
    out.push('<span class="rb-pz-badge tour">Tournament</span>');
  } else {
    const eloText = formatEloBadge(pz.elo);
    if (eloText) out.push(`<span class="rb-pz-badge elo">${esc(eloText)}</span>`);
  }
  return out.join('');
}

function puzzleTitle(pz, idxInMode) {
  if (pz.title) return pz.title;
  const players = pz.replay?.players || ['p1', 'p2'];
  return `#${idxInMode + 1} · Turn ${pz.puzzleTurn} (${players[0]} vs. ${players[1]})`;
}

// ---------------------------------------------------------------- wiring (landing + header)
export function wirePuzzles() {
  const fileIn = $id('pzFileIn');
  if (fileIn) fileIn.onchange = () => { const f = fileIn.files[0]; fileIn.value = ''; handlePackFile(f); };

  const btnHdr = $id('btnPuzzles');
  if (btnHdr) btnHdr.onclick = async () => {
    await ensureDefaultPack();
    const list = puzzlesInMode(selectedMode);
    if (list.length) { openPuzzle(list[0]); return; }
    exitPuzzle();
    history.pushState(null, '', location.pathname);
    showPage('landing');
    renderLandingPuzzles();
    $id('puzzlesSec')?.scrollIntoView({behavior: 'smooth', block: 'start'});
  };

  // Drag-and-drop JSON onto the landing Puzzles sheet
  const sec = $id('puzzlesSec');
  if (sec) {
    sec.addEventListener('dragover', e => { e.preventDefault(); sec.classList.add('rb-pz-drop'); });
    sec.addEventListener('dragleave', () => sec.classList.remove('rb-pz-drop'));
    sec.addEventListener('drop', e => {
      e.preventDefault(); sec.classList.remove('rb-pz-drop');
      const f = e.dataTransfer?.files?.[0];
      if (f) handlePackFile(f);
    });
  }
}

export function renderLandingPuzzles() {
  const body = $id('puzzlesLanding');
  if (!body) return;
  if (!packTried) {
    ensureDefaultPack().then(() => renderLandingPuzzles());
  }
  const counts = Object.fromEntries(PUZZLE_MODES.map(m => [m.id, puzzlesInMode(m.id).length]));
  const tabs = PUZZLE_MODES.map(m =>
    `<button type="button" class="button ${selectedMode === m.id ? 'cur' : ''}" data-pz-mode="${m.id}">${esc(m.name)} <small>(${counts[m.id]})</small></button>`
  ).join('');
  const list = puzzlesInMode(selectedMode);
  const meta = modeMeta(selectedMode);
  const rows = list.length ? list.map((pz, i) => {
    const st = progress.get(pz.id);
    const mark = st === 'solved' ? '<span class="rb-pz-st ok">Solved</span>' : st === 'revealed' ? '<span class="rb-pz-st rev">Revealed</span>' : '';
    const badges = puzzleMetaBadgesHTML(pz);
    return `<a href="#pz-${esc(pz.id)}" class="blocklink rb-pz-item" data-open-pz="${esc(pz.id)}">` +
      `<span><small>${esc(pz.replay.format)} · Turn ${pz.puzzleTurn} · ${pz.side === 'p2' ? 'P2' : 'P1'}</small><br>` +
      `<strong>${esc(puzzleTitle(pz, i))}</strong></span>` +
      `<span class="rb-pz-tags">${mark}${badges}</span></a>`;
  }).join('') : `<p class="rb-dim">${pack ? 'No puzzles in this mode.' : 'No puzzle pack loaded yet. Choose or drop a Puzzle Pack JSON file.'}</p>`;

  body.innerHTML =
    `<div class="rb-row rb-pz-toolbar">` +
      `<label class="button rb-pz-upload" for="pzFileIn">Load Puzzle Pack JSON</label>` +
      `<span class="rb-note">${pack ? `${esc(pack.title)} (${pack.puzzles.length} puzzles)` : 'Drop a .json pack here'}</span>` +
    `</div>` +
    (packErr ? `<p class="rb-err">${esc(packErr)}</p>` : '') +
    `<div class="rb-tabs rb-pz-tabs">${tabs}</div>` +
    `<p class="rb-note rb-pz-desc">${esc(meta.desc)}</p>` +
    `<div class="rb-links rb-pz-list">${rows}</div>`;

  for (const b of body.querySelectorAll('[data-pz-mode]')) b.onclick = () => { selectedMode = b.dataset.pzMode; renderLandingPuzzles(); };
  for (const a of body.querySelectorAll('[data-open-pz]')) a.onclick = e => {
    e.preventDefault();
    const pz = (pack?.puzzles || []).find(x => x.id === a.dataset.openPz);
    if (pz) openPuzzle(pz);
  };
}

// ---------------------------------------------------------------- opening & playing a puzzle
export async function openPuzzle(pz) {
  stopPlayback();
  await S.ready;
  selectedMode = pz.mode;
  const foeSide = 1 - pz.mySide;
  S.puzzle = {
    puzzle: pz,
    mySide: pz.mySide,
    foeSide,
    solved: false,
    revealed: false,
    stepIdx: 0,
    attempts: [],
    lastGrade: null,
    lastUserChoice: null,
    showAllActions: false,
    playback: null,
    viewingRefutation: null,
    spoilersMerged: false,
    err: '',
  };
  // Hide foe sets while unsolved in CTS mode (prevents load.js Smogon auto-fill + calc leaks).
  updateHeaderButtons();
  const known = pz.hideFoeSets
    ? [pz.mySide === 0 ? pz.sets[0] : null, pz.mySide === 1 ? pz.sets[1] : null]
    : pz.sets;
  await loadText(JSON.stringify(pz.replay), {
    ephemeral: true,
    known,
    hideFoeSets: pz.hideFoeSets,
    puzzleSide: pz.mySide,
    startTurn: pz.puzzleTurn,
    key: 'pz-' + pz.id,
  });
  showPage('viewer');
  updateHeaderButtons();
  // Switch viewpoint so "You" is always at the bottom when playing side p2.
  setViewpoint(pz.side === 'p2');
  window.dispatchEvent(new Event('resize'));
  renderChapterBar(null);
  renderPuzzleBar();
  renderPuzzlePanel();
}

function userDecisionCount(pz) {
  if (!pz.pv?.length) return 1;
  return Math.max(1, pz.pv.filter(s => s.myAct).length);
}

// Called from picker.js when the user submits a move in an unsolved puzzle.
export function submitPuzzleMove(pos, pick, gimmick) {
  const ps = S.puzzle;
  if (!ps || ps.solved) return;
  const pz = ps.puzzle;
  if (ps.viewingRefutation) {
    stopPlayback();
    ps.viewingRefutation = null;
    ps.playback = null;
    go('r' + pz.puzzleTurn);
    return;
  }
  const req = pos.battle?.sides[ps.mySide]?.activeRequest;
  if (!req || req.wait) return;

  stopPlayback();
  ps.err = '';
  const userCan = choiceToCanonical(pick, gimmick, req, 0);
  if (!userCan) { ps.err = 'Could not read your move choice.'; renderPuzzlePanel(pos); return; }

  const curStep = pz.pv?.[ps.stepIdx] || null;
  const stepActions = curStep?.actions?.length ? curStep.actions : (ps.stepIdx === 0 ? pz.actions : null);
  const expectedAct = curStep?.myAct || null;
  const grade = gradeAction(userCan, stepActions, expectedAct, {tier: pz.tier, mode: pz.mode});

  ps.attempts.push({stepIdx: ps.stepIdx, userCan, grade});
  ps.lastGrade = grade;
  ps.lastUserChoice = userCan;

  if (grade.tier !== 'best') {
    clearPicks();
    renderPanels();
    return;
  }

  // Winning choice: advance through PV step(s) if present.
  if (curStep) {
    let stepPos = pos;
    // In CTS mode, merge spoilerSets before stepping the final user decision so hidden foe oppAct resolves cleanly.
    if (shouldRevealSpoilersBeforeStep(pz, ps.stepIdx)) {
      revealSpoilerSets(ps);
      try {
        const onReplay = pos.kind === 'turn' || pos.kind === 'preview';
        stepPos = onReplay
          ? {kind: pos.kind, t: pos.t, battle: replayTurnPos(pos.t, S.study.sets).battle}
          : {kind: 'line', battle: compute(S.cur).battle};
      } catch {}
    }
    const ok = advanceStep(stepPos, pick, gimmick, curStep);
    if (!ok) { renderPuzzlePanel(stepPos); return; }
    // Check if there is another user decision step in the PV.
    const curNode = S.study.nodes[S.cur];
    const b = curNode ? compute(S.cur).battle : stepPos.battle;
    const myNextReq = b?.sides[ps.mySide]?.activeRequest;
    const moreUserSteps = !b?.ended && ps.stepIdx < pz.pv.length && !!pz.pv[ps.stepIdx].myAct && !!(myNextReq && !myNextReq.wait);
    if (moreUserSteps) {
      renderPanels();
      return;
    }
  }
  completePuzzle({revealed: false});
}

function advanceStep(pos, myPick, myGimmick, stepSpec) {
  const ps = S.puzzle, pz = ps.puzzle;
  const choices = {};
  choices[pid(ps.mySide)] = myPick.startsWith('move') && myGimmick ? `${myPick} ${myGimmick}` : myPick;

  const oppReq = pos.battle.sides[ps.foeSide].activeRequest;
  if (oppReq && !oppReq.wait) {
    if (stepSpec.oppAct) {
      const res = resolveCanonicalAction(stepSpec.oppAct, oppReq, 0);
      if (!res.ok) { ps.err = `PV opponent action error: ${res.error}`; return false; }
      choices[pid(ps.foeSide)] = res.choice;
    }
  }

  const onReplay = pos.kind === 'turn' || pos.kind === 'preview';
  let parent = onReplay ? 'r' + pos.t : S.cur;
  let sets = onReplay ? S.study.sets : undefined;
  let id = addNode(parent, choices, stepSpec.forced || [], stepSpec.seed, sets);
  let computed;
  try {
    computed = compute(id);
  } catch (e) {
    deleteNode(id);
    ps.err = `Could not step PV: ${e.message || e}`;
    return false;
  }
  ps.stepIdx++;

  // Auto-advance any opponent-only forced switches between user decision steps.
  while (ps.stepIdx < pz.pv.length && !computed.battle.ended) {
    const b = computed.battle;
    const myReq = b.sides[ps.mySide].activeRequest;
    if (myReq && !myReq.wait) break;
    const oReq = b.sides[ps.foeSide].activeRequest;
    const nextStep = pz.pv[ps.stepIdx];
    if (!oReq || oReq.wait || !nextStep?.oppAct) break;
    const res = resolveCanonicalAction(nextStep.oppAct, oReq, 0);
    if (!res.ok) { ps.err = `PV follow-up error: ${res.error}`; break; }
    const nextId = addNode(id, {[pid(ps.foeSide)]: res.choice}, nextStep.forced || [], nextStep.seed, undefined);
    try {
      computed = compute(nextId);
      id = nextId;
      ps.stepIdx++;
    } catch (e) {
      deleteNode(nextId);
      ps.err = `Could not step PV follow-up: ${e.message || e}`;
      break;
    }
  }

  clearPicks();
  go(id, {animate: true});
  return true;
}

function revealSpoilerSets(ps) {
  if (!ps || ps.spoilersMerged) return;
  const pz = ps.puzzle;
  if (!pz?.spoilerSets) return;
  ps.spoilersMerged = true;
  S.base = mergeSpoilerSets(S.base, pz.spoilerSets, ps.foeSide);
  S.study.sets = mergeSpoilerSets(S.study.sets, pz.spoilerSets, ps.foeSide);
  for (const n of Object.values(S.study.nodes)) {
    if (n.sets) n.sets = mergeSpoilerSets(n.sets, pz.spoilerSets, ps.foeSide);
  }
  S.replayPos.clear();
  S.lines.clear();
  S.realDice.clear();
}

function completePuzzle({revealed}) {
  stopPlayback();
  const ps = S.puzzle;
  if (!ps) return;
  const pz = ps.puzzle;
  ps.solved = true;
  ps.revealed = !!revealed;
  ps.viewingRefutation = null;
  progress.set(pz.id, revealed ? 'revealed' : 'solved');

  // Reveal spoilerSets (CTS mode) into S.base and S.study.sets so @smogon/calc & Teams tab unlock accurately.
  revealSpoilerSets(ps);
  renderPuzzleBar();
  renderPanels();
}

// ---------------------------------------------------------------- multi-step playback (pv + followUp + refutations)
function scheduleNextPlaybackStep(ps) {
  clearPlaybackTimer();
  const poll = () => {
    playbackTimer = null;
    if (S.puzzle !== ps || !ps.playback?.playing) return;
    const pb = ps.playback;
    const curStep = pb.steps[pb.idx];
    if (!curStep || S.cur !== curStep.id) {
      pb.playing = false;
      renderPuzzlePanel();
      return;
    }
    if (pb.idx >= pb.steps.length - 1) {
      pb.playing = false;
      renderPuzzlePanel();
      return;
    }
    if (S.psb && !S.psb.atQueueEnd && !S.psb.paused) {
      playbackTimer = setTimeout(poll, 220);
      return;
    }
    // Brief beat between turns so the updated HP/Speed strip registers smoothly before the next turn animates.
    playbackTimer = setTimeout(() => {
      playbackTimer = null;
      if (S.puzzle !== ps || !ps.playback?.playing) return;
      if (S.cur !== curStep.id) { pb.playing = false; renderPuzzlePanel(); return; }
      pb.idx++;
      const nextStep = pb.steps[pb.idx];
      if (!nextStep) { pb.playing = false; renderPuzzlePanel(); return; }
      go(nextStep.id, {animate: true});
      if (pb.idx < pb.steps.length - 1) scheduleNextPlaybackStep(ps);
      else { pb.playing = false; renderPuzzlePanel(); }
    }, 200);
  };
  playbackTimer = setTimeout(poll, 200);
}

function playStepsIntoTree(steps, {label = 'Line', followUpStartIdx = -1, isRefutation = false} = {}) {
  stopPlayback();
  const ps = S.puzzle;
  if (!ps || !steps?.length) return;
  const pz = ps.puzzle;
  ps.err = '';
  go('r' + pz.puzzleTurn);
  let parent = 'r' + pz.puzzleTurn;
  let sets = S.study.sets;
  let battle = E.takeover(S.rep, pz.puzzleTurn, S.study.sets, [11, 22, 33, 44]).battle;
  const built = [];
  let taggedFollowUp = false;

  for (let i = 0; i < steps.length; i++) {
    if (battle.ended) break;
    const st = steps[i];
    const choices = {};
    const myReq = battle.sides[ps.mySide].activeRequest;
    const oppReq = battle.sides[ps.foeSide].activeRequest;
    const needMy = !!(myReq && !myReq.wait);
    const needOpp = !!(oppReq && !oppReq.wait);
    if (needMy && st.myAct) {
      const r = resolveCanonicalAction(st.myAct, myReq, 0);
      if (!r.ok) {
        if (!built.length) ps.err = r.error;
        break;
      }
      choices[pid(ps.mySide)] = r.choice;
    }
    if (needOpp && st.oppAct) {
      const r = resolveCanonicalAction(st.oppAct, oppReq, 0);
      if (!r.ok) {
        if (!built.length) ps.err = r.error;
        break;
      }
      choices[pid(ps.foeSide)] = r.choice;
    }
    // Require a choice for every side that currently has a non-wait active request.
    if ((needMy && !choices[pid(ps.mySide)]) || (needOpp && !choices[pid(ps.foeSide)]) || !Object.keys(choices).length) {
      break;
    }
    const id = addNode(parent, choices, st.forced || [], st.seed, sets);
    try {
      battle = compute(id).battle;
      const isFollowUp = st.phase === 'followUp' || (followUpStartIdx >= 0 && i >= followUpStartIdx);
      if (isFollowUp && !taggedFollowUp) {
        S.study.nodes[id].comment = st.label || 'Follow-up';
        taggedFollowUp = true;
      }
      built.push({id, phase: isFollowUp ? 'followUp' : (st.phase || 'pv'), label: st.label || '', turn: st.turn});
      parent = id; sets = undefined;
    } catch (e) {
      deleteNode(id);
      if (!built.length) ps.err = e.message || String(e);
      break;
    }
  }
  clearPicks();
  if (!built.length) {
    renderPuzzlePanel();
    return;
  }

  ps.playback = {
    label,
    steps: built,
    idx: 0,
    hasFollowUp: built.some(s => s.phase === 'followUp'),
    playing: built.length > 1,
    isRefutation: !!isRefutation,
  };
  if (isRefutation && !ps.solved) {
    ps.viewingRefutation = {label};
  }
  go(built[0].id, {animate: true});
  if (built.length > 1) scheduleNextPlaybackStep(ps);
}

function playSolutionPV() {
  const ps = S.puzzle;
  if (!ps) return;
  const pz = ps.puzzle;
  const sol = buildSolutionLine(pz);
  if (sol.steps.length) {
    playStepsIntoTree(sol.steps, {label: 'Solution line', followUpStartIdx: sol.followUpStartIdx, isRefutation: false});
    return;
  }
  go('r' + pz.puzzleTurn);
  renderPanels();
}

function playActionBranch(actRow, {isRefutation = false} = {}) {
  const ps = S.puzzle;
  if (!ps || !actRow) return;
  const pz = ps.puzzle;
  const built = buildActionLine(actRow, pz);
  if (built.steps.length) {
    const label = isRefutation ? `Refutation (${actRow.label})` : actRow.isBest ? 'Solution line' : `Line: ${actRow.label}`;
    playStepsIntoTree(built.steps, {label, followUpStartIdx: built.followUpStartIdx, isRefutation});
    return;
  }
  // Fallback when no opponent reply is stored: return to puzzle turn so user can pick opponent move & play.
  go('r' + pz.puzzleTurn);
  renderPanels();
}

// ---------------------------------------------------------------- OTS Speed + Key Item/Tera strip
function currentBattleForStrip(pz, pos) {
  if (pos?.battle) return pos.battle;
  try {
    if (S.cur && !isReplayPos(S.cur) && S.study?.nodes?.[S.cur]) return compute(S.cur).battle;
    if (S.rep && S.study?.sets) {
      const t = isReplayPos(S.cur) ? replayTurn(S.cur) : pz.puzzleTurn;
      const turn = (t >= 1 && t <= S.rep.lastTurn) ? t : pz.puzzleTurn;
      return replayTurnPos(turn, S.study.sets).battle;
    }
  } catch {}
  return null;
}

function otsStripHTML(pz, ps, pos) {
  if (!pz || pz.hideFoeSets) return '';
  const battle = currentBattleForStrip(pz, pos);
  const sidesOrder = [
    {si: ps.mySide, label: 'You'},
    {si: ps.foeSide, label: 'Foe'},
  ];

  const rowsHTML = sidesOrder.map(({si, label}) => {
    let chips = [];
    if (battle?.sides?.[si]) {
      const side = battle.sides[si];
      const alive = side.pokemon.filter(p => !p.fainted);
      alive.sort((a, b) => (b.isActive ? 1 : 0) - (a.isActive ? 1 : 0));
      const sideTeraUsed = side.pokemon.some(p => !!p.terastallized) ||
        (battle.gen >= 9 && !side.pokemon.some(p => !!p.canTerastallize));
      const tailwind = !!side.sideConditions?.tailwind;
      const weather = battle.field?.weather || '';
      const terrain = battle.field?.terrain || '';

      chips = alive.map(p => {
        const species = p.species?.name || p.name || '?';
        const itemName = p.item ? (E?.Dex?.items?.get(p.item)?.name || p.item) : '';
        const abilId = p.ability || p.baseAbility || '';
        const abilName = abilId ? (E?.Dex?.abilities?.get(abilId)?.name || abilId) : '';
        const protoQuark = p.isActive
          ? (p.volatiles?.quarkdrive?.bestStat === 'spe' ? 'QD'
            : p.volatiles?.protosynthesis?.bestStat === 'spe' ? 'Proto' : false)
          : false;
        const speInfo = computeEffectiveSpeed({
          storedSpe: p.storedStats?.spe,
          baseSpe: p.species?.baseStats?.spe,
          ev: p.set?.evs?.spe ?? 0,
          iv: p.set?.ivs?.spe ?? 31,
          level: p.level || 100,
          nature: p.set?.nature || '',
          boost: p.isActive ? (p.boosts?.spe || 0) : 0,
          item: itemName,
          ability: abilName,
          status: p.status || '',
          protoQuarkSpe: protoQuark,
          tailwind: p.isActive && tailwind,
          weather: p.isActive ? weather : '',
          terrain: p.isActive ? terrain : '',
          unburdenActive: !!(p.isActive && p.volatiles?.unburden),
        });
        const speText = formatSpeedBadge(speInfo);
        const tera = p.terastallized || p.teraType || '';
        let teraHTML = '';
        if (p.terastallized) {
          teraHTML = `<span class="rb-ots-tera active t-${esc(p.terastallized)}" title="Terastallized (${esc(p.terastallized)})">Tera ${esc(p.terastallized)}</span>`;
        } else if (tera && !sideTeraUsed) {
          teraHTML = `<span class="rb-ots-tera avail t-${esc(tera)}" title="Tera available: ${esc(tera)}">Tera ${esc(tera)}</span>`;
        } else if (tera) {
          teraHTML = `<span class="rb-ots-tera spent" title="Tera already spent by this side (${esc(tera)})">Tera ${esc(tera)}</span>`;
        }
        const moves = (p.moveSlots || []).map(m => m.move).filter(Boolean);
        const tip = [
          species,
          speText,
          itemName || 'No item',
          abilName,
          tera ? `Tera ${tera}${p.terastallized ? ' (active)' : sideTeraUsed ? ' (spent)' : ''}` : '',
          moves.length ? moves.join(' / ') : '',
        ].filter(Boolean).join(' · ');
        const speCls = speInfo.boost > 0 || protoQuark ? 'up' : speInfo.boost < 0 || p.status === 'par' ? 'dn' : '';
        return `<span class="rb-ots-mon ${p.isActive ? 'active' : ''}" title="${esc(tip)}">` +
          `<strong class="rb-ots-sp">${esc(species)}</strong>` +
          `<span class="rb-ots-spe ${speCls}">${esc(speText)}</span>` +
          `<span class="rb-ots-item ${itemName ? '' : 'none'}">${esc(itemName || 'No item')}</span>` +
          (abilName ? `<span class="rb-ots-abil">${esc(abilName)}</span>` : '') +
          teraHTML +
        `</span>`;
      });
    } else if (Array.isArray(pz.sets?.[si])) {
      chips = pz.sets[si].filter(Boolean).map(s => {
        const species = s.species || s.name || '?';
        const baseSpe = E?.Dex?.species?.get(species)?.baseStats?.spe || 0;
        const speInfo = baseSpe ? computeEffectiveSpeed({
          baseSpe, ev: s.evs?.spe ?? 0, iv: s.ivs?.spe ?? 31, level: s.level || 100,
          nature: s.nature || '', item: s.item || '', ability: s.ability || '',
        }) : null;
        const speText = speInfo ? formatSpeedBadge(speInfo) : '';
        const itemName = s.item || '';
        const abilName = s.ability || '';
        const teraHTML = s.teraType ? `<span class="rb-ots-tera avail t-${esc(s.teraType)}">Tera ${esc(s.teraType)}</span>` : '';
        return `<span class="rb-ots-mon">` +
          `<strong class="rb-ots-sp">${esc(species)}</strong>` +
          (speText ? `<span class="rb-ots-spe">${esc(speText)}</span>` : '') +
          `<span class="rb-ots-item ${itemName ? '' : 'none'}">${esc(itemName || 'No item')}</span>` +
          (abilName ? `<span class="rb-ots-abil">${esc(abilName)}</span>` : '') +
          teraHTML +
        `</span>`;
      });
    }
    return `<div class="rb-ots-row"><span class="rb-ots-who ${si === ps.mySide ? 'you' : 'foe'}">${label}</span><div class="rb-ots-mons">${chips.join('')}</div></div>`;
  }).join('');

  return `<div class="rb-ots" aria-label="Open team sheet speed, item, and Tera summary">${rowsHTML}</div>`;
}

function playbackBannerHTML(ps, pz) {
  const pb = ps.playback;
  if (!pb || !pb.steps.length) return '';
  const curIdx = pb.steps.findIndex(s => s.id === S.cur);
  if (curIdx < 0) return '';
  pb.idx = curIdx;
  const cur = pb.steps[curIdx];
  const total = pb.steps.length;
  const isFollowUp = cur.phase === 'followUp';
  const phaseBadge = isFollowUp ? ' <span class="rb-pz-badge followup">Follow-up</span>' : '';
  const statusText = pb.playing
    ? `${esc(pb.label)} · Step ${curIdx + 1} / ${total}`
    : `${esc(pb.label)} · Step ${curIdx + 1} / ${total}${curIdx === total - 1 ? (pb.hasFollowUp ? ' (incl. Follow-up)' : '') : ''}`;
  const hasNext = curIdx < total - 1;
  return `<div class="rb-pz-pb">` +
    `<span class="rb-pz-pbtxt">${statusText}${phaseBadge}</span>` +
    `<span class="rb-pz-btns">` +
      (hasNext ? `<button type="button" class="button" id="btnPzStepNext">Next step &rsaquo;</button>` : '') +
      (pb.playing ? `<button type="button" class="button" id="btnPzStopPlay">Stop</button>` : '') +
      `<button type="button" class="button" id="btnPzBackTurn">Back to Turn ${pz.puzzleTurn}</button>` +
    `</span></div>`;
}

// ---------------------------------------------------------------- viewer bars & analysis panel
export function renderPuzzleBar() {
  const bar = $id('puzzleBar');
  if (!bar) return;
  if (!S.puzzle) { bar.hidden = true; bar.innerHTML = ''; return; }
  const pz = S.puzzle.puzzle;
  const list = puzzlesInMode(pz.mode);
  const idx = list.findIndex(x => x.id === pz.id);
  const prev = idx > 0 ? list[idx - 1] : null;
  const next = idx >= 0 && idx < list.length - 1 ? list[idx + 1] : null;
  const nonEmptyModes = PUZZLE_MODES.map(m => ({m, n: puzzlesInMode(m.id).length})).filter(x => x.n > 0);
  const tabsHTML = nonEmptyModes.length > 1
    ? `<span class="rb-pz-bartabs">${nonEmptyModes.map(({m, n}) =>
        `<button type="button" class="button ${pz.mode === m.id ? 'cur' : ''}" data-bar-mode="${m.id}">${esc(m.short)} (${n})</button>`
      ).join('')}</span>`
    : '';
  const badges = puzzleMetaBadgesHTML(pz);

  bar.hidden = false;
  bar.innerHTML =
    `<button type="button" class="button" id="pzPrev" ${prev ? '' : 'disabled'} title="Previous puzzle">&lsaquo;</button>` +
    `<span class="rb-pz-pos"><strong>${esc(modeMeta(pz.mode).short)}</strong> ${idx >= 0 ? `${idx + 1} / ${list.length}` : ''}</span>` +
    badges +
    `<button type="button" class="button" id="pzNext" ${next ? '' : 'disabled'} title="Next puzzle">&rsaquo;</button>` +
    tabsHTML +
    `<button type="button" class="button" id="pzBack">All puzzles</button>`;

  if (prev) $id('pzPrev').onclick = () => openPuzzle(prev);
  if (next) $id('pzNext').onclick = () => openPuzzle(next);
  $id('pzBack').onclick = () => {
    exitPuzzle();
    history.pushState(null, '', location.pathname);
    showPage('landing');
    renderLandingPuzzles();
  };
  for (const b of bar.querySelectorAll('[data-bar-mode]')) b.onclick = () => {
    const mList = puzzlesInMode(b.dataset.barMode);
    if (mList.length) openPuzzle(mList[0]);
  };
}

export function renderPuzzlePanel(pos = null) {
  const el = $id('puzzleSec');
  if (!el) return;
  const ps = S.puzzle;
  if (!ps) { el.hidden = true; el.innerHTML = ''; return; }
  const pz = ps.puzzle;
  const list = puzzlesInMode(pz.mode);
  const idx = list.findIndex(x => x.id === pz.id);
  const next = idx >= 0 && idx < list.length - 1 ? list[idx + 1] : null;
  const totalSteps = userDecisionCount(pz);
  const completedSteps = pz.pv?.slice(0, ps.stepIdx).filter(s => s.myAct).length || 0;

  // If user navigated back to puzzleTurn manually, exit refutation view cleanly.
  if (ps.viewingRefutation && S.cur === 'r' + pz.puzzleTurn) {
    ps.viewingRefutation = null;
  }

  const otsHTML = '';
  const pbHTML = playbackBannerHTML(ps, pz);

  let statusHTML = '';
  if (!ps.solved) {
    const prompt = pz.prompt || (pz.mode === 'ots_forced_win' ? 'Find the winning move.' : pz.mode === 'cts_cover_all_sets' ? 'Find the move that covers all opponent sets.' : 'Find the move that maximizes your win equity.');
    const stepTag = totalSteps > 1 ? ` <small class="rb-dturn">Step ${Math.min(completedSteps + 1, totalSteps)} / ${totalSteps}</small>` : '';
    let fb = '';
    if (ps.lastGrade) {
      if (ps.lastGrade.tier === 'best') {
        fb = `<div class="rb-pz-fb best"><strong>Best move!</strong> Find the follow-up.</div>`;
      } else {
        const cls = ps.lastGrade.tier === 'good' ? 'good' : 'bad';
        const matched = ps.lastGrade.matchedAction;
        const canRefute = canPlayUnsolvedRefutation(pz, ps, matched);
        const msg = ps.lastGrade.isLockInNearMiss
          ? `<strong>${esc(ps.lastGrade.label)}</strong>`
          : `<strong>${esc(ps.lastGrade.label)}</strong> (−${ps.lastGrade.regretPct.toFixed(1)}% win equity). Try again or reveal.`;
        const acts = [];
        if (canRefute && !ps.viewingRefutation) {
          acts.push(`<button type="button" class="button" id="btnPzPlayRef">Play refutation</button>`);
        }
        if (ps.viewingRefutation) {
          acts.push(`<button type="button" class="button" id="btnPzRetryTurn"><strong>Retry Turn ${pz.puzzleTurn}</strong></button>`);
        }
        fb = `<div class="rb-pz-fb ${cls}"><span class="rb-pz-fbmsg">${msg}</span>` +
          (acts.length ? `<span class="rb-pz-btns">${acts.join('')}</span>` : '') + `</div>`;
      }
    }
    statusHTML =
      otsHTML +
      `<div class="rb-pz-head"><h2>${esc(prompt)}${stepTag}</h2>` +
      `<span class="rb-pz-btns"><button type="button" class="button" id="btnPzReveal">Reveal solution</button></span></div>` +
      pbHTML +
      fb + (ps.err ? `<p class="rb-err">${esc(ps.err)}</p>` : '');
  } else {
    const g = ps.lastGrade;
    const headMsg = ps.revealed ? 'Solution revealed'
      : g ? `Solved — ${g.label}${g.regretPct > 0 ? ` (−${g.regretPct.toFixed(1)}%)` : ''}` : 'Solved';
    const cls = ps.revealed ? 'rev' : 'best';
    const sol = buildSolutionLine(pz);
    const hasPlayPV = sol.steps.length > 0;
    const humanLabel = pz.humanActLabel || (pz.humanAct ? formatCanonicalAction(pz.humanAct) : '');
    const humanHTML = humanLabel
      ? `<p class="rb-pz-human">In the real game, the player chose <strong>${esc(humanLabel)}</strong>.</p>`
      : '';
    statusHTML =
      `<div class="rb-pz-head"><h2 class="rb-pz-title ${cls}">${esc(headMsg)}</h2>` +
      `<span class="rb-pz-btns">` +
        (hasPlayPV ? `<button type="button" class="button" id="btnPzPlayPV" title="${sol.followUpStartIdx >= 0 ? 'Play solution + follow-up turns' : 'Play solution line'}">Play line</button>` : '') +
        `<button type="button" class="button" id="btnPzRetry">Retry</button>` +
        (next ? `<button type="button" class="button" id="btnPzNext"><strong>Next &rsaquo;</strong></button>` : '') +
      `</span></div>` +
      pbHTML +
      otsHTML +
      (ps.err ? `<p class="rb-err">${esc(ps.err)}</p>` : '') +
      humanHTML +
      (pz.explanation ? `<p class="rb-pz-exp">${esc(pz.explanation)}</p>` : '') +
      actionsTableHTML(pz, ps.lastUserChoice, ps.showAllActions) +
      worldBreakdownHTML(pz) +
      mcStatsHTML(pz) +
      spoilerSetsHTML(pz, ps.foeSide);
  }

  el.hidden = false;
  el.innerHTML = statusHTML;

  const rev = $id('btnPzReveal');
  if (rev) rev.onclick = () => completePuzzle({revealed: true});
  const pvBtn = $id('btnPzPlayPV');
  if (pvBtn) pvBtn.onclick = () => playSolutionPV();
  const retry = $id('btnPzRetry');
  if (retry) retry.onclick = () => openPuzzle(pz);
  const nxt = $id('btnPzNext');
  if (nxt && next) nxt.onclick = () => openPuzzle(next);

  const playRef = $id('btnPzPlayRef');
  if (playRef && ps.lastGrade?.matchedAction) {
    playRef.onclick = () => playActionBranch(ps.lastGrade.matchedAction, {isRefutation: true});
  }
  const retryTurn = $id('btnPzRetryTurn');
  if (retryTurn) {
    retryTurn.onclick = () => {
      stopPlayback();
      ps.viewingRefutation = null;
      ps.playback = null;
      go('r' + pz.puzzleTurn);
    };
  }
  const backTurn = $id('btnPzBackTurn');
  if (backTurn) {
    backTurn.onclick = () => {
      stopPlayback();
      ps.viewingRefutation = null;
      ps.playback = null;
      go('r' + pz.puzzleTurn);
    };
  }
  const stopBtn = $id('btnPzStopPlay');
  if (stopBtn) {
    stopBtn.onclick = () => { stopPlayback(); renderPuzzlePanel(pos); };
  }
  const stepNext = $id('btnPzStepNext');
  if (stepNext && ps.playback) {
    stepNext.onclick = () => {
      const pb = ps.playback;
      clearPlaybackTimer();
      pb.playing = false;
      const nextStep = pb.steps[pb.idx + 1];
      if (nextStep) {
        pb.idx++;
        go(nextStep.id, {animate: true});
      }
    };
  }
  const toggleMoves = $id('btnPzToggleMoves');
  if (toggleMoves) {
    toggleMoves.onclick = () => {
      ps.showAllActions = !ps.showAllActions;
      renderPuzzlePanel(pos);
    };
  }
  for (const b of el.querySelectorAll('[data-play-act]')) b.onclick = () => {
    const aRow = pz.actions?.[Number(b.dataset.playAct)];
    if (aRow) playActionBranch(aRow, {isRefutation: !aRow.isBest});
  };
}

function actionsTableHTML(pz, userChoice, showAll = false) {
  const {rows, hiddenCount, totalCount} = selectDisplayedActions(pz.actions, userChoice, {showAll});
  const hasMin = pz.actions.some(a => a.minWinPct !== undefined);
  const hasPlay = pz.actions.some(a => buildActionLine(a, pz).steps.length > 0);
  const body = rows.map(({action: a, idx: i}) => {
    const isBest = a.regretPct <= 2.0 || a.isBest;
    const isMine = userChoice && canonicalActionsMatch(userChoice, a.act);
    const tag = a.isTrap ? ' <span class="rb-pz-tag trap">Trap</span>' : isBest ? ' <span class="rb-pz-tag best">Best</span>' : '';
    const mine = isMine ? ' <span class="rb-pz-tag mine">You</span>' : '';
    const canPlay = buildActionLine(a, pz).steps.length > 0;
    return `<tr class="${isBest ? 'best' : a.isTrap ? 'trap' : ''}">` +
      `<td>${esc(a.label)}${tag}${mine}</td>` +
      `<td class="num"><b>${a.winPct.toFixed(1)}%</b></td>` +
      (hasMin ? `<td class="num rb-pz-opt">${a.minWinPct !== undefined ? a.minWinPct.toFixed(1) + '%' : '—'}</td>` : '') +
      `<td class="num">${a.regretPct > 0 ? '−' + a.regretPct.toFixed(1) + '%' : '0.0%'}</td>` +
      (hasPlay ? `<td class="num">${canPlay ? `<button type="button" class="button" data-play-act="${i}" title="Play line vs toughest reply">Play line</button>` : ''}</td>` : '') +
    `</tr>`;
  }).join('');
  const toggleHTML = hiddenCount > 0
    ? `<div class="rb-pz-more"><button type="button" class="rb-linkbtn" id="btnPzToggleMoves">${showAll ? 'Hide extra moves' : `Show all ${totalCount} moves`}</button></div>`
    : '';
  return `<table class="rb-pz-tbl"><thead><tr><th>Move</th><th class="num">Win %</th>` +
    (hasMin ? `<th class="num rb-pz-opt">Min %</th>` : '') +
    `<th class="num">Regret</th>` +
    (hasPlay ? `<th class="num"></th>` : '') +
    `</tr></thead><tbody>${body}</tbody></table>${toggleHTML}`;
}

function worldBreakdownHTML(pz) {
  if (!pz.worldBreakdown?.length) return '';
  const actKeys = [...new Set(pz.worldBreakdown.flatMap(w => Object.keys(w.minWinPctByAct || w.winPctByAct || {})))].slice(0, 4);
  const rows = pz.worldBreakdown.map(w => {
    const map = w.minWinPctByAct || w.winPctByAct || {};
    const wt = w.weightPct ?? (w.weight !== undefined ? w.weight * 100 : null);
    return `<tr><td>${esc(w.label || 'World')}</td><td class="num">${wt !== null ? wt.toFixed(1) + '%' : '—'}</td>` +
      actKeys.map(k => `<td class="num">${typeof map[k] === 'number' ? map[k].toFixed(1) + '%' : '—'}</td>`).join('') + `</tr>`;
  }).join('');
  return `<div class="rb-pz-sub"><h3>Opponent set worlds</h3>` +
    `<table class="rb-pz-tbl"><thead><tr><th>Set cluster</th><th class="num">Weight</th>` +
    actKeys.map(k => `<th class="num">${esc(k)}</th>`).join('') +
    `</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function mcStatsHTML(pz) {
  const mc = pz.mcStats;
  if (!mc) return '';
  const gain = typeof mc.bestWinPct === 'number' && typeof mc.secondWinPct === 'number'
    ? (mc.bestWinPct - mc.secondWinPct).toFixed(1) : null;
  const extras = [
    mc.critRate !== undefined ? `Crit ${Number(mc.critRate).toFixed(1)}%` : '',
    mc.missRate !== undefined ? `Miss ${Number(mc.missRate).toFixed(1)}%` : '',
    mc.statusRate !== undefined ? `Status ${Number(mc.statusRate).toFixed(1)}%` : '',
  ].filter(Boolean).join(' · ');
  return `<div class="rb-pz-sub"><h3>Monte Carlo confirmation (${esc(mc.n ?? 100)} games/arm)</h3>` +
    `<p class="rb-pz-mc">Best: <b>${Number(mc.bestWinPct ?? 0).toFixed(1)}%</b> · 2nd best: <b>${Number(mc.secondWinPct ?? 0).toFixed(1)}%</b>` +
    (gain !== null ? ` · Gain: <b>+${gain}%</b>` : '') +
    (extras ? ` <span class="rb-note">(${esc(extras)})</span>` : '') + `</p></div>`;
}

function spoilerSetsHTML(pz, foeSide) {
  if (!pz.hideFoeSets || !pz.spoilerSets) return '';
  const foeList = Array.isArray(pz.spoilerSets[0]) ? pz.spoilerSets[foeSide] : pz.spoilerSets;
  if (!Array.isArray(foeList) || !foeList.length) return '';
  const lines = foeList.filter(Boolean).map(s => {
    const bits = [s.item ? `@ ${s.item}` : '', s.ability || '', s.teraType ? `Tera ${s.teraType}` : '', Array.isArray(s.moves) && s.moves.length ? s.moves.join(' / ') : ''].filter(Boolean);
    return `<li><b>${esc(s.name || s.species)}</b> ${esc(bits.join(' · '))}</li>`;
  }).join('');
  return lines ? `<div class="rb-pz-sub"><h3>Revealed opponent sets</h3><ul class="rb-pz-sets">${lines}</ul></div>` : '';
}
