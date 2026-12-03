// Opening a replay (link, log, saved replay file or exported study), sharing a study (as a link or as text), and which page
// the address shows.
import {S, E, $id, hash, clearPicks, store} from './state.js';
import {newStudy, loadSaved, save} from './study.js';
import {cleanStudy} from './clean.js';
import {go} from './navigation.js';
import {renderLanding} from './landing.js';
import {pasteText} from './teams.js';
import {isFresh} from './replay.js';
import {studyInAddress, startOfStudy, openSharedStudy, renderChapterBar, keptChapter} from './chapters.js';
import {exitPuzzle} from './puzzles.js';

export const SAMPLE = 'oumonotype-82345404';

// ---------------------------------------------------------------- pages
// The address says what to show: the landing page, ?r=<replay id, or the key of a saved study of a pasted log>, or
// #s=<a shared study>; ?c=<id>&r=<key>: that replay as a chapter of a study of several (chapters.js), #c=<a shared one>.
export async function route() {
  exitPuzzle();
  let key = new URLSearchParams(location.search).get('r');
  const shared = location.hash.startsWith('#s='), sharedChapters = location.hash.startsWith('#c='), inStudy = studyInAddress();
  showPage(key || shared || sharedChapters || inStudy ? 'viewer' : 'landing');
  if (!key && !shared && !sharedChapters && !inStudy) { renderLanding(); return; }
  await S.ready;
  try {
    if (sharedChapters) key = await openSharedStudy();
    else if (!key && !shared) key = startOfStudy(inStudy);
    renderChapterBar(shared ? null : key);   // (at once, while the replay loads)
    if (shared) await openSharedLink();
    else if (key !== S.key) await openKey(key);
    renderChapterBar();
  } catch (e) {
    history.replaceState(null, '', location.pathname);
    showPage('landing'); renderLanding();
    $id('openErr').textContent = e.message || String(e);
  }
}
// Show a replay (by id or saved key), with its own address.
export function visit(key) {
  history.pushState(null, '', '?r=' + encodeURIComponent(key));
  route();
}
export function showPage(page) {
  $id('landing').hidden = page !== 'landing';
  $id('viewer').hidden = $id('viewerBtns').hidden = page !== 'viewer';
  document.body.dataset.page = page;
  if (page === 'landing') document.title = 'Replay Study';
}
// (a pasted log is kept with its study, and with the studies it is a chapter of; a shared copy's key is "<replay id>~<n>")
async function openKey(key) {
  const saved = loadSaved(key), meta = saved?.meta || {}, kept = !saved && keptChapter(key);
  if (meta.log) await loadText(meta.log, {key});
  else if (kept) await loadText(kept.log, {key, known: kept.teams});
  else {
    const id = meta.replayId || key.split('~')[0];
    await loadText(await fetchReplay(id), {replayId: id, key});
  }
}

// Load a replay or an exported study ({rbv, log, study}). shown: the viewer already shows this replay;
// replayId: it is replay.pokemonshowdown.com/<replayId> (share links use it); study: open this study of it;
// key: keep it under this key (not the replay's own); shared: it came from someone's link.
// known: both teams in full (a new battle started here).
export async function loadText(text, {shown = false, replayId = null, study = null, key = null, shared = false, known = null, ephemeral = false, hideFoeSets = false, puzzleSide = null, startTurn = null} = {}) {
  const t = String(text || '').trim();
  let exported = null;
  if (t.startsWith('{')) { try { const j = JSON.parse(t); if (j && j.rbv && j.log) exported = j; } catch {} }
  const rep = E.parseReplayInput(exported ? exported.log : t);

  S.rep = rep;
  S.replayId = replayId;
  S.ephemeral = !!ephemeral;
  S.key = key || replayKey(rep);
  S.lines.clear(); S.replayPos.clear(); S.realDice.clear();
  S.stats = await fetchStats(rep.formatid);
  S.cbEnd = E.clientAt(rep, rep.lastTurn + 1);
  const foeSide = hideFoeSets && (puzzleSide === 0 || puzzleSide === 1) ? 1 - puzzleSide : -1;
  S.base = E.revealedTeams(rep).map((team, si) => team.map(k => E.suggestSet(k, si === foeSide ? null : S.stats, rep.gen)));
  const raw = study || exported?.study || (ephemeral ? null : loadSaved(S.key));
  // a new battle's teams are known in full: given now, or kept in its study since
  const full = known || (isFresh(rep) && raw?.sets);
  if (full) S.base = S.base.map((side, si) => side.map(b => {
    const s = (full[si] || []).find(x => x && x.name === b.name);
    return s ? {...b, ...s, pasted: true, fixed: {moves: s.moves.filter(Boolean), item: true, ability: true, tera: true}} : b;
  }));
  S.study = cleanStudy(raw || newStudy(), S.base);
  // what the landing page lists (a log that is not on the replay site is kept, to open it again)
  const was = S.study.meta || {};
  S.study.meta = {format: rep.tier || rep.formatid, players: [S.cbEnd.p1.name, S.cbEnd.p2.name],
    ...(replayId ? {replayId} : {log: rep.lines.join('\n')}), ...(shared || was.shared ? {shared: true} : {})};
  S.study.opened = Date.now();
  save();
  document.title = `${S.study.name || S.study.meta.players.join(' vs. ')} - Replay Study`;

  clearPicks(); S.err = '';
  if (!shown) S.psMode = '';   // rebuild the viewer for this replay
  S.cur = '';
  // (a new battle without team preview starts at its first turn; a puzzle starts at its puzzleTurn)
  go(Number.isInteger(startTurn) ? 'r' + startTurn : full && rep.lastTurn >= 1 ? 'r1' : 'r0');
}

// A new battle between two teams (pasted, or PokéPaste links): the simulator starts it, and it opens like a replay.
// Teams that Showdown's validator rejects in the format are not played: returns what Showdown says to each instead,
// [{team: 'Team 1', message}].
export async function startFresh(format, teamTexts) {
  const validator = import('./validator.js');   // (loads while the teams do)
  validator.catch(() => {});
  await S.ready;
  const texts = await Promise.all(teamTexts.map(t => pasteText(t)));
  const teams = texts.map((t, si) => {
    const sets = E.parseTeam(t);
    if (!sets.length) throw new Error(`Team ${si + 1}: no Pokémon found.`);
    return sets;
  });
  const formatid = String(format || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '') || 'gen9ou';
  const rejected = (await validator).rejections(formatid, texts).map((message, si) => message && {team: `Team ${si + 1}`, message}).filter(Boolean);
  if (rejected.length) return rejected;
  const {log, sets} = E.freshBattle(formatid, teams);
  showPage('viewer');
  await loadText(log, {known: sets});
  history.pushState(null, '', '?r=' + encodeURIComponent(S.key));
  renderChapterBar();
}

// Where a replay's study is kept: its replay id, or for a log that has none a hash of it.
export const replayKey = rep => rep.meta.id || 'log-' + hash(rep.lines.slice(0, 40).join('\n') + rep.lines.length);

// Usage stats for a format (null for formats without them).
let statsIndex = null;
async function fetchStats(formatid) {
  try {
    statsIndex ||= fetch('stats/index.json').then(r => r.json());
    const id = E.statsFormat(formatid, await statsIndex);   // (a VGC regulation uses its year's: gen9vgc2026regi -> gen9vgc2026)
    if (!id) return null;
    const r = await fetch('stats/' + id + '.json');
    return r.ok ? await r.json() : null;
  } catch { statsIndex = null; return null; }
}

// replay.pokemonshowdown.com/<id> (or psim.us/r/<id>), with or without .json/.log, to <id>.
export function replayIdFrom(s) {
  const m = String(s || '').trim().replace(/[?#].*$/, '').replace(/\.(json|log|html)$/, '')
    .match(/^(?:https?:\/\/)?(?:replay\.pokemonshowdown\.com|psim\.us\/r)\/([a-z0-9-]+)$/i);
  return m ? m[1] : null;
}
export async function fetchReplay(id) {
  const r = await fetch(`https://replay.pokemonshowdown.com/${id}.json`);
  if (!r.ok) throw new Error(r.status === 404 ? 'Replay not found (it may be private or deleted).' : `Could not load the replay (${r.status}).`);
  return r.text();
}

// ---------------------------------------------------------------- share links
// The study without what only this browser needs (the log goes along once, and when it was opened here).
const shareable = () => ({...S.study, meta: undefined, opened: undefined});

// The link carries the study, deflated, after #s= (and the replay's id, or its whole log if it is not on the replay site).
async function shareLink() {
  // (a private replay's id holds its password: send the battle itself, not a way into the replay)
  const byId = S.replayId && !/pw$/.test(S.replayId);
  const payload = {rbv: 1, study: shareable(), ...(byId ? {id: S.replayId} : {log: S.rep.lines.join('\n')})};
  const stream = new Blob([JSON.stringify(payload)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const data = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return location.origin + location.pathname + '#s=' + data;
}

// Open the study in the page's link (then the address becomes the replay's, so a reload keeps local changes).
export async function openSharedLink() {
  const m = /^#s=([\w-]+)$/.exec(location.hash);
  if (!m) return;
  const binary = atob(m[1].replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const payload = JSON.parse(await new Response(stream).text());
  const text = payload.id ? await fetchReplay(payload.id) : payload.log;
  const key = sharedKey(replayKey(E.parseReplayInput(text)), payload.study);
  await loadText(text, {replayId: payload.id || null, study: payload.study, key, shared: true});
  history.replaceState(null, '', '?r=' + encodeURIComponent(S.key));
}
// Someone else's study never replaces yours: if you have lines or notes on this replay (kept under own) that differ, theirs
// is kept beside yours, as "<replay>~<its hash>" (the same link opens the same copy again).
export function sharedKey(own, study) {
  const mine = loadSaved(own);
  const hasWork = s => s && (Object.keys(s.nodes || {}).length || Object.values(s.notes || {}).some(n => n?.comment || n?.glyph));
  return hasWork(mine) && JSON.stringify(mine.nodes) !== JSON.stringify(study?.nodes) ? own + '~' + hash(JSON.stringify(study || {})) : own;
}

// ---------------------------------------------------------------- dialogs
export function wireDialogs() {
  const loader = $id('loader'), sharer = $id('sharer');
  $id('btnLoad').onclick = () => { loader.hidden = false; $id('loadErr').textContent = ''; $id('replayUrl').focus(); };
  $id('btnShare').onclick = async () => {
    $id('exportBox').value = JSON.stringify({rbv: 1, log: S.rep.lines.join('\n'), study: shareable()});
    $id('shareLink').value = await shareLink();
    $id('copyMsg').textContent = ''; sharer.hidden = false;
    $id('btnCopyLink').focus();   // (so Esc closes it)
  };
  $id('fileIn').onchange = async () => { const f = $id('fileIn').files[0]; if (f) $id('pasteBox').value = await f.text(); };
  $id('btnDoLoad').onclick = () => loadFrom(async () => {
    const id = replayIdFrom($id('replayUrl').value) || replayIdFrom($id('pasteBox').value);
    return id ? {text: await fetchReplay(id), replayId: id} : {text: $id('pasteBox').value};
  });
  $id('replayUrl').onkeydown = e => { if (e.key === 'Enter') $id('btnDoLoad').click(); };
  $id('btnSample').onclick = () => { $id('loader').hidden = true; visit(SAMPLE); };
  $id('btnCancel').onclick = () => { loader.hidden = true; };
  const copy = async (box, done) => {
    try { await navigator.clipboard.writeText(box.value); $id('copyMsg').textContent = done; }
    catch { box.select(); $id('copyMsg').textContent = 'Press Ctrl+C to copy'; }
  };
  $id('btnCopyLink').onclick = () => copy($id('shareLink'), 'Link copied');
  $id('btnCopy').onclick = () => copy($id('exportBox'), 'Text copied');
  $id('btnCloseShare').onclick = () => { sharer.hidden = true; };
  for (const modal of [loader, sharer, $id('importer'), $id('rejected')]) {
    modal.addEventListener('click', e => { if (e.target === modal) modal.hidden = true; });
    modal.addEventListener('keydown', e => { if (e.key === 'Escape') modal.hidden = true; });
  }
}

async function loadFrom(get) {
  $id('loadErr').textContent = '';
  const wasLanding = !$id('landing').hidden;
  try {
    const {text, replayId} = await get();
    await S.ready;
    E.parseReplayInput(text.trim().startsWith('{') ? JSON.parse(text).log || text : text);   // (fails here on a bad paste, before the page changes)
    showPage('viewer');
    await loadText(text, {replayId});
    history.pushState(null, '', '?r=' + encodeURIComponent(S.key));
    renderChapterBar();
    $id('loader').hidden = true; $id('pasteBox').value = ''; $id('replayUrl').value = '';
  } catch (e) {
    if (wasLanding) showPage('landing');
    $id('loadErr').textContent = e.message || String(e);
  }
}
