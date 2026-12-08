// The Showdown replay viewer (replay-embed.js builds it; we drive Replays.battle).
// Replay positions seek the replay's own battle; a line gets a fresh battle fed the replay up to where the line starts,
// then the line's protocol, so it plays exactly like a real replay.
import {S, E, $id, esc, clearPicks} from './state.js';
import {isReplayPos, replayTurn, pathTo, compute, save} from './study.js';
import {startIndex, playerName} from './replay.js';
import {renderPanels, go, step} from './navigation.js';
import {pickerOn, setPicker} from './picker.js';
import {renderChapterBar} from './chapters.js';

const FADE = {hyperfast: 40, fast: 50, normal: 300, slow: 500, reallyslow: 1000};
const DELAY = {hyperfast: 1, fast: 1, normal: 1, slow: 1000, reallyslow: 3000};

export const isPlaying = () => !!(S.psb && !S.psb.paused && !S.psb.atQueueEnd);

// Ensure the viewer's perspective matches wantSwitched (true = p2 at bottom, false = p1 at bottom).
export function setViewpoint(wantSwitched) {
  if (S.psb && !!S.psb.viewpointSwitched !== !!wantSwitched) S.psb.switchViewpoint();
}

// Called once the embed has built its viewer.
export function attachToEmbed() {
  fixEffectUrls();
  document.body.classList.add('dark');
  // Showdown's Last turn / Next turn / Reset walk the study (your lines included) rather than the raw log.
  Replays.rewind = () => step('prev');
  Replays.ff = () => step('next');
  Replays.reset = () => go('r0');
  Replays.muted = true;
  try { Replays.battle.setMute(true); } catch {}
  const settings = Replays.$('.replay-controls-2');
  settings.find('.soundchooser, .colorchooser').hide();
  Replays.$('.startsoundchooser').remove();
  const pickerHtml = '<div class="chooser leftchooser pickerchooser"> <em>Move&nbsp;picker:</em> <div><button value="on">On</button><button value="off">Off</button></div> </div>';
  const speedChooser = settings.find('.speedchooser');
  if (speedChooser.length) speedChooser.after(pickerHtml);
  else settings.prepend(pickerHtml);
  settings.find('.pickerchooser button').on('click', e => { e.preventDefault(); e.stopPropagation(); setPicker(e.currentTarget.value === 'on'); });
  const under = Replays.$('.rb-under');
  if (under.length) under.after('<div class="rb-ots-dock" id="otsDock" hidden></div>');
  else Replays.$el.append('<div class="rb-ots-dock" id="otsDock" hidden></div>');
  showPickerSetting();
  S.psb = Replays.battle; S.psMode = 'main';
  listen(S.psb);
}

function formatEvs(evs) {
  if (!evs || typeof evs !== 'object') return '';
  const labels = [['hp', 'HP'], ['atk', 'Atk'], ['def', 'Def'], ['spa', 'SpA'], ['spd', 'SpD'], ['spe', 'Spe']];
  return labels.filter(([k]) => evs[k] > 0).map(([k, lbl]) => `${evs[k]} ${lbl}`).join(' / ');
}

const otsIcon = species => { try { return Dex.getPokemonIcon(species); } catch { return ''; } };
const otsMoveType = moveName => {
  try {
    const m = E?.Dex?.moves?.get?.(moveName);
    return (m && m.exists && m.type) ? m.type : 'Normal';
  } catch { return 'Normal'; }
};

function renderOtsMon(mon, {fainted = false, active = false} = {}) {
  const sp = mon.species || mon.name || '?';
  const itemHtml = mon.item
    ? `<span class="rb-ots-carditem">@ ${esc(mon.item)}</span>`
    : `<span class="rb-ots-carditem none">No item</span>`;
  const teraHtml = mon.teraType ? `<span class="rb-type t-${esc(mon.teraType)}">${esc(mon.teraType)}</span>` : '';
  const stateBadge = active
    ? `<span class="rb-ots-state active">Active</span>`
    : fainted ? `<span class="rb-ots-state fnt">FNT</span>` : '';
  const evStr = formatEvs(mon.evs);
  const infoParts = [];
  if (mon.ability) infoParts.push(`<span class="rb-ots-ab">${esc(mon.ability)}</span>`);
  if (evStr) infoParts.push(`<span class="rb-ots-ev">${esc(evStr)}</span>`);
  if (mon.nature) infoParts.push(`<strong>${esc(mon.nature)}</strong>`);
  const info = infoParts.length ? `<div class="rb-ots-info">${infoParts.join(' &middot; ')}</div>` : '';
  const moves = Array.isArray(mon.moves) && mon.moves.length
    ? `<div class="rb-ots-moves">${mon.moves.filter(Boolean).map(m => {
      const t = otsMoveType(m);
      return `<span class="rb-ots-mv t-${esc(t)}">${esc(m)}</span>`;
    }).join('')}</div>`
    : '';
  return `<div class="rb-ots-cardmon${active ? ' active' : ''}${fainted ? ' fainted' : ''}">` +
    `<div class="rb-ots-cardhdr">` +
      `<span class="rb-picon rb-ots-picon" style="${otsIcon(sp)}"></span>` +
      `<div class="rb-ots-title"><strong>${esc(sp)}</strong> ${itemHtml}</div>` +
      `<span class="rb-ots-badges">${teraHtml}${stateBadge}</span>` +
    `</div>` +
    `${info}${moves}</div>`;
}

// Pinned Open Team Sheet dropdowns inside .replay-controls-2 (right where Music & Color scheme used to sit).
export function renderOtsDock(pos) {
  const dock = $id('otsDock');
  if (!dock) return;
  const hasShowteam = !!(S.rep?.lines?.some(l => l.startsWith('|showteam|')));
  const ps = S.puzzle;
  if (!ps && !hasShowteam) {
    dock.hidden = true;
    dock.innerHTML = '';
    delete dock.dataset.key;
    return;
  }
  const sets = S.study?.sets || ps?.puzzle?.sets;
  if (!sets || !Array.isArray(sets[0]) || !Array.isArray(sets[1])) {
    dock.hidden = true;
    dock.innerHTML = '';
    return;
  }
  const ctsHidden = !!(ps && ps.puzzle?.hideFoeSets && !ps.solved);
  const battle = pos?.battle || null;
  const sides = ps
    ? [{si: ps.mySide, label: 'You', hide: false}, {si: ps.foeSide, label: 'Opponent', hide: ctsHidden}]
    : [{si: 0, label: playerName(0), hide: false}, {si: 1, label: playerName(1), hide: false}];

  const key = `${S.key || ''}:${ctsHidden ? 'cts' : 'ots'}`;
  const isDesktop = typeof window !== 'undefined' && window.innerWidth > 1000;
  const openMap = new Map();
  const fntOpen = new Set();
  if (dock.dataset.key === key) {
    dock.querySelectorAll('details[data-ots-si]').forEach(el => {
      openMap.set(el.dataset.otsSi, !!el.open);
    });
    dock.querySelectorAll('details[data-ots-fnt]').forEach(el => {
      if (el.open) fntOpen.add(el.dataset.otsFnt);
    });
  }
  dock.dataset.key = key;

  const visibleSides = sides.filter(s => !s.hide && sets[s.si]?.length);
  const html = visibleSides.map(({si, label}) => {
    const faintedNames = new Set();
    const activeNames = new Set();
    if (battle?.sides?.[si]) {
      for (const p of battle.sides[si].pokemon) {
        if (p.fainted || !p.hp) {
          if (p.species?.name) faintedNames.add(p.species.name);
          if (p.name) faintedNames.add(p.name);
        }
      }
      for (const a of (battle.sides[si].active || [])) {
        if (a && !a.fainted && a.hp) {
          if (a.species?.name) activeNames.add(a.species.name);
          if (a.name) activeNames.add(a.name);
        }
      }
    }
    const ordered = sets[si].map((mon, idx) => {
      const active = activeNames.has(mon.species) || activeNames.has(mon.name);
      const fainted = faintedNames.has(mon.species) || faintedNames.has(mon.name);
      return {mon, idx, active, fainted, rank: active ? 0 : (fainted ? 2 : 1)};
    }).sort((a, b) => (a.rank - b.rank) || (a.idx - b.idx));
    const alive = ordered.filter(x => !x.fainted);
    const dead = ordered.filter(x => x.fainted);
    const aliveCards = alive.map(({mon, active}) => renderOtsMon(mon, {active, fainted: false})).join('');
    const deadNames = dead.map(({mon}) => esc(mon.species || mon.name || '?')).join(', ');
    const deadOpen = fntOpen.has(String(si)) ? ' open' : '';
    const deadBlock = dead.length
      ? `<details class="rb-ots-fntgrp" data-ots-fnt="${si}"${deadOpen}><summary>Fainted (${dead.length}): <span>${deadNames}</span></summary>` +
        `<div class="rb-ots-fntlist">${dead.map(({mon}) => renderOtsMon(mon, {active: false, fainted: true})).join('')}</div></details>`
      : '';
    const wantOpen = openMap.has(String(si)) ? openMap.get(String(si)) : isDesktop;
    const isOpen = wantOpen ? ' open' : '';
    const sideRole = ps ? (si === ps.mySide ? 'you' : 'foe') : (si === 0 ? 'you' : 'foe');
    const countTag = `<span class="rb-ots-cnt">${alive.length}/${ordered.length} alive</span>`;
    return `<details class="rb-ots-sheet ${sideRole}" data-ots-si="${si}"${isOpen}>` +
      `<summary><span class="rb-ots-dot"></span>${esc(label)}${countTag}</summary>` +
      `<div class="rb-ots-card">${aliveCards}${deadBlock}</div>` +
      `</details>`;
  }).join('');

  dock.dataset.count = String(visibleSides.length);
  dock.innerHTML = html;
  dock.hidden = !html;
}

// battle-animations.js only prefixes its effect images with Dex.fxPrefix if Dex existed when it ran, which the
// embed's load order does not guarantee; unprefixed paths 404 and moves animate without their effects.
function fixEffectUrls() {
  if (!window.BattleEffects || !Dex.fxPrefix) return;
  for (const e of Object.values(BattleEffects)) if (e && e.url && !/^(https?:)?\/\//.test(e.url)) e.url = Dex.fxPrefix + e.url;
}

export function showPickerSetting() {
  const on = pickerOn();
  Replays.$('.pickerchooser button').each((_, b) => { b.classList.toggle('sel', (b.value === 'on') === on); });
}

// A Battle keeps a single listener, so ours also forwards to the embed's controls.
function listen(battle) { battle.subscribe(state => { Replays.update(state); onBattleEvent(state); }); }

let lockedBackdropKey = null;
let lockedBackdropBg = '';

function captureBackdrop() {
  if (lockedBackdropKey === S.key && lockedBackdropBg) return;
  const bg = Replays.$('.battle .backdrop').css('background-image') || '';
  if (bg && bg !== 'none') { lockedBackdropKey = S.key; lockedBackdropBg = bg; }
}

function applyBackdrop(b) {
  if (lockedBackdropKey !== S.key || !lockedBackdropBg) { captureBackdrop(); return; }
  Replays.$('.battle .backdrop').css('background-image', lockedBackdropBg);
  if (b?.scene?.$bg) b.scene.$bg.css('background-image', lockedBackdropBg);
}

function newBattle(lines) {
  const old = Replays.battle;
  const switched = old && old.viewpointSwitched;
  captureBackdrop();
  try { old.destroy(); } catch {}
  Replays.$('.battle').empty(); Replays.$('.battle-log').empty();
  const b = new Battle({id: S.key, $frame: Replays.$('.battle'), $logFrame: Replays.$('.battle-log'), log: lines, isReplay: true, paused: true, autoresize: true});
  applyBackdrop(b);
  const speed = Replays.$('.speedchooser button.sel').val() || 'normal';
  b.messageShownTime = DELAY[speed]; b.messageFadeTime = FADE[speed];
  b.scene.updateAcceleration();
  b.setMute(!!Replays.muted);
  if (switched) b.switchViewpoint();
  Replays.battle = b; S.psb = b;
  listen(b);
  Replays.update();
}

// While the replay plays, keep the study in step with it. A line pauses once it has played out (a replay's battle
// would wait for more of the log), so the controls show Play again.
function onBattleEvent(state) {
  if (S.seeking) return;
  if (S.psMode !== 'main') {
    if (state === 'atqueueend' && !S.psb.paused) { S.psb.pause(); renderPanels(); }
    return;
  }
  const b = S.psb;
  if (S.stopAt && b.turn >= S.stopAt) { S.stopAt = null; b.pause(); }
  const t = b.ended ? S.rep.lastTurn + 1 : Math.min(b.turn, S.rep.lastTurn + 1);
  const playing = isPlaying();
  if ('r' + t !== S.cur) { S.cur = 'r' + t; clearPicks(); renderPanels(); }
  else if (playing !== S.wasPlaying) renderPanels();
  S.wasPlaying = playing;
}

// Show S.cur in the viewer; with animate, a line's last step plays out instead of appearing at once.
export function showPosition(animate) {
  S.seeking = true;
  try {
    if (isReplayPos(S.cur)) {
      if (S.psMode !== 'main') { newBattle(S.rep.lines); S.psMode = 'main'; }
      const t = replayTurn(S.cur);
      if (t === 0) S.psb.reset(); else { S.psb.seekTurn(t > S.rep.lastTurn ? Infinity : t); S.psb.pause(); }
      applyBackdrop(S.psb);
    } else {
      const path = pathTo(S.cur);
      const last = compute(S.cur).lines;
      const parent = path.length > 1 ? path[path.length - 2] : null;
      if (animate && parent && S.psMode === 'line:' + parent && S.psb && S.psb.atQueueEnd) {
        S.psMode = 'line:' + S.cur;
        for (const l of last) S.psb.add(l);
        if (S.psb.paused) S.psb.play();
      } else {
        const from = replayTurn(S.study.nodes[path[0]].parent);
        const replayPart = S.rep.lines.slice(0, from === 0 ? startIndex() : S.rep.turnIdx[from] + 1);
        const earlier = path.slice(0, -1).flatMap(id => compute(id).lines);
        S.psMode = 'line:' + S.cur;
        newBattle(animate ? replayPart.concat(earlier) : replayPart.concat(earlier, last));
        S.psb.seekTurn(Infinity);
        applyBackdrop(S.psb);
        if (animate) { for (const l of last) S.psb.add(l); S.psb.play(); }
      }
    }
  } finally { S.seeking = false; }
  showTitle();
}

// The study's name (when it has one) over the format and players; the pencil renames it.
function showTitle() {
  const name = S.study?.name, who = `${esc(playerName(0))} vs. ${esc(playerName(1))}`, format = esc(S.rep.tier || S.rep.formatid);
  $id('rbTitle').innerHTML = (name ? `<strong>${esc(name)}</strong><br><small class="rb-sub">${format} · ${who}</small>` : `<strong>${format}</strong><br>${who}`) +
    (isReplayPos(S.cur) ? '' : ' <span class="rb-mode">Your line</span>') +
    ` <button type="button" class="rb-linkbtn rb-rename" id="btnRename" title="Name this study" aria-label="Name this study"><i class="fa fa-pencil" aria-hidden="true"></i></button>`;
  $id('btnRename').onclick = rename;
}
function rename() {
  const title = $id('rbTitle');
  title.innerHTML = `<input class="textbox rb-nameinput" id="studyName" maxlength="80" placeholder="${esc(S.rep.tier || S.rep.formatid)}" value="${esc(S.study.name || '')}" aria-label="Study name">`;
  const input = $id('studyName');
  input.focus(); input.select();
  let done = false;
  const finish = keep => {
    if (done) return; done = true;
    if (keep) {
      const v = input.value.trim().slice(0, 80);
      if (v) S.study.name = v; else delete S.study.name;
      save();
      document.title = `${v || S.study.meta?.players?.join(' vs. ') || 'Replay'} - Replay Study`;
      renderChapterBar();   // (a chapter goes by the study's name)
    }
    showTitle();
  };
  input.onkeydown = e => { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); };
  input.onblur = () => finish(true);
}
