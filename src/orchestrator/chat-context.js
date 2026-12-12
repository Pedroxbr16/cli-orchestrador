import { redact } from '../memory/memory-manager.js';

export const LATEST_TURN = { task: 1500, answer: 3500 };
export const OLDER_TURN = { task: 450, answer: 850 };
export const OLDER_TURN_LIMIT = 5;
const OLDER_CONTEXT_BYTES = 6 * 1024;

export function compactChatTurn(turn, limits) {
  return {
    task: redact(turn.task).slice(0, limits.task),
    answer: redact(turn.answer).slice(0, limits.answer),
  };
}

export function sameChatProfile(turn, profile) {
  return Boolean(turn && turn.agent === profile.agent && turn.engine === profile.engine &&
    (turn.model ?? null) === (profile.model ?? null));
}

export function selectChatHistory(turns, profile) {
  const history = [];
  let bytes = 2; // Colchetes do array JSON.
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (!sameChatProfile(turn, profile)) continue;
    const entry = compactChatTurn(turn, OLDER_TURN);
    const size = Buffer.byteLength(JSON.stringify(entry)) + (history.length ? 1 : 0);
    if (bytes + size > OLDER_CONTEXT_BYTES) continue;
    history.push(entry);
    bytes += size;
  }
  return history.reverse();
}
