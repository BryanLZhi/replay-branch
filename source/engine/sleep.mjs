// Gen 1-9 sleep-turn helpers shared by the position editor, dice panel and takeover.
// In @pkmn/sim (gens 2-9), slp.onBeforeMove decrements statusState.time before checking <= 0,
// so time = 1 wakes immediately on this turn (0 turns asleep), time = 2 sleeps 1 turn, time = 3 sleeps 2 turns (Rest),
// and time = 4 sleeps 3 turns. In gen 1, waking up consumes the turn, so time = 1..7 directly.

export function sleepTurnRange(gen) {
  if (gen === 1) return {min: 1, max: 7, defaultTurns: 4, wakeConsumesTurn: true};
  if (gen === 2) return {min: 0, max: 6, defaultTurns: 3, wakeConsumesTurn: false};
  if (gen === 3 || gen === 4) return {min: 0, max: 4, defaultTurns: 2, wakeConsumesTurn: false};
  return {min: 0, max: 3, defaultTurns: 2, wakeConsumesTurn: false};
}

export function clampSleepTurns(turns, gen) {
  const {min, max, defaultTurns} = sleepTurnRange(gen);
  const n = Number.isInteger(turns) ? turns : defaultTurns;
  return Math.max(min, Math.min(max, n));
}

export function sleepTurnsToTime(turns, gen) {
  const n = clampSleepTurns(turns, gen);
  return gen === 1 ? n : n + 1;
}

export function sleepTimeToTurns(time, gen) {
  const {min, max, defaultTurns} = sleepTurnRange(gen);
  if (!Number.isFinite(time)) return defaultTurns;
  const raw = gen === 1 ? Math.round(time) : Math.round(time) - 1;
  return Math.max(min, Math.min(max, raw));
}

export function sleepTurnOptions(gen) {
  const {min, max} = sleepTurnRange(gen);
  const out = [];
  for (let n = min; n <= max; n++) {
    let label;
    if (gen === 1) {
      label = n === 1 ? '1 turn (wakes)' : n === 2 ? '2 turns (Rest = 2)' : `${n} turns`;
    } else if (n === 0) {
      label = '0 (wakes this turn)';
    } else if (n === 1) {
      label = '1 turn asleep';
    } else if (n === 2) {
      label = '2 turns asleep (Rest = 2)';
    } else {
      label = `${n} turns asleep`;
    }
    out.push([n, label]);
  }
  return out;
}

export function formatSleepRollOption(v, gen = 9) {
  if (gen === 1) return v === 1 ? '1 turn asleep' : `${v} turns asleep`;
  const n = Math.max(0, v - 1);
  if (n === 0) return '0 (wakes this turn)';
  return n === 1 ? '1 turn asleep' : `${n} turns asleep`;
}

export function formatSleepSummary(turns, gen = 9) {
  const n = clampSleepTurns(turns, gen);
  return gen >= 2 && n === 0 ? 'wakes' : `${n}t`;
}
