import { codexQuotas } from '../agents/adapters/codex-quotas.js';
import { openCodeQuotas } from '../agents/adapters/opencode.js';

const queryLimits = { codex: codexQuotas, opencode: openCodeQuotas };
const QUOTA_TTL = 60_000;
const numbers = new Intl.NumberFormat('pt-BR');
const percentages = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });

export const formatTokens = (count) => numbers.format(count);
export const quotaPercent = (remaining) => percentages.format(Math.min(100, Math.max(0, remaining))) + '%';

export function createChatUsage() {
  const limits = new Map();
  const session = { input: 0, output: 0, measured: 0, turns: 0 };
  let last;
  const remember = (engine, rows) => limits.set(engine, { rows, checkedAt: Date.now() });

  return {
    get last() { return last; },
    get session() { return session; },
    quotas(engine = last?.engine) { return limits.get(engine)?.rows ?? []; },
    record({ engine, model, actualModel, usage, quotas }) {
      last = { engine, model: actualModel ?? model, usage };
      session.turns++;
      if (usage) {
        session.input += usage.input;
        session.output += usage.output;
        session.measured++;
      }
      if (quotas?.length) remember(engine, quotas);
    },
    rememberLimits(engine, quotas) {
      if (engine && quotas?.length) remember(engine, quotas);
    },
    async refresh(engine, { force = false, cancelSignal } = {}) {
      if (!Object.hasOwn(queryLimits, engine)) return;
      const cached = limits.get(engine);
      if (!force && cached && Date.now() - cached.checkedAt < QUOTA_TTL) return;
      const deadline = AbortSignal.timeout(3000);
      const signal = cancelSignal ? AbortSignal.any([cancelSignal, deadline]) : deadline;
      try {
        const rows = await queryLimits[engine](signal);
        if (!cancelSignal?.aborted) remember(engine, rows);
      } catch {
        if (!cancelSignal?.aborted) remember(engine, []);
      }
    },
  };
}
