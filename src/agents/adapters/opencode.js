import { assertAgentContextExecution } from '../../permissions/permission-manager.js';
import { appendAudit } from '../../logger/audit.js';
import { agentPrompt } from '../agent-prompt.js';
import { openCodeEndpoint, openCodeHeaders } from '../opencode-connection.js';

const RESPONSE_LIMIT = 256 * 1024;
const CATALOG_LIMIT = 2 * 1024 * 1024;
const ANSWER_LIMIT = 32 * 1024;

function engineError(message, code = 'AGENT_EXECUTION_ERROR') {
  return Object.assign(new Error(`OpenCode: ${message}`), { code });
}

function modelRef(model) {
  if (!model) return undefined;
  const slash = model.indexOf('/');
  if (slash < 1 || slash === model.length - 1 || /\s/.test(model)) {
    throw engineError('informe o modelo no formato provedor/modelo.');
  }
  return { providerID: model.slice(0, slash), id: model.slice(slash + 1) };
}

async function readResponse(response, limit = RESPONSE_LIMIT) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > limit) throw engineError(`resposta excede o limite de ${limit / 1024} KiB.`);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw engineError('resposta JSON inválida.');
  }
}

export async function openCodeQuotas(signal) {
  const base = openCodeEndpoint();
  if (!base) return [];
  const endpoint = new URL('/api/experimental/usage/limits', base);
  const response = await fetch(endpoint, { headers: openCodeHeaders(), redirect: 'error', signal });
  if (!response.ok) {
    await response.body?.cancel();
    return [];
  }
  const { data } = await readResponse(response);
  const labels = { rolling: 'OpenCode Go · 5 h', weekly: 'OpenCode Go · semanal', monthly: 'OpenCode Go · mensal' };
  const quotas = Object.entries(labels).flatMap(([period, label]) => {
    const meter = data?.go?.[period];
    if (!Number.isFinite(meter?.percent)) return [];
    return [{ label, remaining: 100 - meter.percent, resetsAt: meter.resetsAt / 1000 }];
  });
  for (const [index, budget] of (Array.isArray(data?.budgets) ? data.budgets : []).entries()) {
    if (!Number.isFinite(budget?.limit) || !Number.isFinite(budget.spent) || budget.limit <= 0) continue;
    quotas.push({
      label: `Console · orçamento ${index + 1}`,
      remaining: (1 - budget.spent / budget.limit) * 100,
      resetsAt: budget.resetsAt / 1000,
    });
  }
  return quotas;
}

export async function openCodeModels(signal) {
  const base = openCodeEndpoint();
  if (!base) return [];
  const response = await fetch(new URL('/api/model', base), {
    headers: openCodeHeaders(), redirect: 'error', signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    return [];
  }
  const { data } = await readResponse(response, CATALOG_LIMIT);
  return (Array.isArray(data) ? data : [])
    .filter((item) => item?.enabled === true && typeof item.providerID === 'string' && typeof item.modelID === 'string')
    .map(({ providerID, modelID, name }) => ({ id: `${providerID}/${modelID}`, label: name }));
}

export class OpenCodeAdapter {
  constructor() {
    this.name = 'OpenCode';
    this.command = 'opencode';
  }

  async run(task, { cwd, context, cancelSignal, timeout = 300000 } = {}) {
    if (!context?.permissions) throw engineError('contexto do agent ausente ou inválido.');
    assertAgentContextExecution(this.name, context.permissions);
    const endpoint = new URL('/api/experimental/generate/text', openCodeEndpoint());
    const model = modelRef(context.model);
    const prompt = `[Oraculo — perfil ${context.agent}, papel ${context.role}]\n` +
      'Geração de texto sem ferramentas. Use apenas o contexto recebido e indique o que não conseguiu verificar.\n' +
      agentPrompt(context, task);
    const deadline = AbortSignal.timeout(Math.min(context.runtime?.timeout ?? timeout, 2_147_483_647));
    const signal = cancelSignal ? AbortSignal.any([cancelSignal, deadline]) : deadline;
    const started = Date.now();
    let status = 'failed';
    try {
      const response = await fetch(endpoint, {
        method: 'POST', redirect: 'error', signal,
        headers: { 'content-type': 'application/json', ...openCodeHeaders() },
        body: JSON.stringify({ prompt, model }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401 || response.status === 403) {
          throw engineError(`servidor recusou a autenticação (HTTP ${response.status}). Confira ORACULO_OPENCODE_PASSWORD ou ORACULO_OPENCODE_TOKEN.`, 'AGENT_AUTH_ERROR');
        }
        const code = response.status === 429 ? 'AGENT_USAGE_LIMIT' : undefined;
        throw engineError(`servidor retornou HTTP ${response.status}.`, code);
      }
      const data = await readResponse(response);
      const text = data?.data?.text;
      if (typeof text !== 'string' || !text.trim()) throw engineError('resposta de texto vazia ou inválida.');
      const output = text.length <= ANSWER_LIMIT
        ? text : text.slice(0, ANSWER_LIMIT) + '\n…[resposta truncada]';
      status = 'completed';
      return { success: true, output };
    } catch (error) {
      if (cancelSignal?.aborted) {
        status = 'canceled';
        throw engineError('execução cancelada.', 'COMMAND_CANCELED');
      }
      if (deadline.aborted) throw engineError('tempo limite de geração excedido.', 'AGENT_TIMEOUT');
      if (error.code) throw error;
      throw engineError('não foi possível acessar a API de geração do servidor V2.');
    } finally {
      await appendAudit({
        agent: context.agent, engine: 'opencode', model: context.model,
        mode: 'text', status, durationMs: Date.now() - started,
      }, { cwd }).catch(() => {
        // Uma falha de auditoria não mascara o resultado da geração.
      });
    }
  }
}
