import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { runProcess } from '../../shell/process.js';
import { gitEnvironment } from '../../git/git-manager.js';
import { createWorktree, removeWorktree, removeWorktreeBranch } from '../../git/worktree.js';
import { policyError } from '../../permissions/policies.js';
import { appendAudit } from '../../logger/audit.js';
import { agentPrompt } from '../agent-prompt.js';
import { isTokenCount, jsonLines, tokenUsage } from '../usage.js';

const ANSWER_LIMIT = 32 * 1024;
const DISALLOWED_TOOLS = ['Bash', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'mcp__*'];
const FORBIDDEN = [
  '--dangerously-skip-permissions', '--permission-mode=bypassPermissions',
  'bypassPermissions', '--allowedTools', '--add-dir',
];

function engineError(message, code) {
  return Object.assign(new Error(message), { code });
}

export function isClaudeWriteContext(context) {
  const permissions = context?.permissions ?? {};
  return permissions.filesystem === 'read-write' || permissions.gitLocal === 'read-write';
}

export function buildClaudeArgs({ prompt, model, progress = false }) {
  if (typeof prompt !== 'string' || !prompt.trim()) {
    throw engineError('O prompt não pode estar vazio.', 'AGENT_EXECUTION_ERROR');
  }
  let modelArgs = [];
  if (model !== undefined && model !== null) {
    if (typeof model !== 'string' || !model.trim() || model.length > 200 || model.startsWith('-')) {
      throw engineError('modelo inválido para o Claude Code.', 'AGENT_EXECUTION_ERROR');
    }
    modelArgs = ['--model', model];
  }
  const args = [
    '--print',
    '--output-format', 'stream-json',
    '--permission-mode', 'plan',
    '--max-turns', '8',
    '--verbose',
    ...(progress ? ['--include-partial-messages'] : []),
    '--disallowedTools', DISALLOWED_TOOLS.join(','),
    ...modelArgs,
    '--', prompt,
  ];
  for (const arg of args) {
    if (FORBIDDEN.includes(arg)) {
      throw engineError(`flag proibida detectada: ${arg}`, 'AGENT_EXECUTION_ERROR');
    }
  }
  return args;
}

export function buildClaudePrompt(context, task) {
  return (
    `[Oraculo — perfil ${context.agent} (engine claude${context.model ? `, model ${context.model}` : ''}, role ${context.role})]\n` +
    agentPrompt(context, task) +
    'REGRAS DESTA EXECUÇÃO:\n' +
    '- Responda em texto. Não modifique arquivos, não execute comandos e não tente ampliar permissões.\n' +
    '- Não use rede, subagentes ou ferramentas MCP; não peça nem exponha credenciais.\n'
  );
}

export function claudeEnv() {
  const env = { LC_ALL: 'C' };
  for (const name of [
    'PATH', 'HOME', 'CLAUDE_CONFIG_DIR',
    'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
    'TMPDIR', 'TMP', 'TEMP', 'SystemRoot', 'SYSTEMROOT', 'USERPROFILE',
  ]) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return env;
}

function classifyFailure(result) {
  const text = `${result.stderr ?? ''}\n${result.stdout ?? ''}`.toLowerCase();
  if (/usage limit|quota|rate limit|too many requests|429/.test(text)) {
    return engineError('Claude Code atingiu limite de uso/quota. Verifique o plano ou aguarde a renovação.', 'AGENT_USAGE_LIMIT');
  }
  if (/unauthorized|401\b|authentication|not logged in|login|api key|apikey|token expired|invalid token/.test(text)) {
    return engineError('Claude Code recusou autenticação. Confira o login do CLI (claude) antes de repetir.', 'AGENT_AUTH_ERROR');
  }
  const detail = (result.stderr ?? '').trim().split(/\r?\n/).find((line) => line.trim())?.slice(0, 300)
    || (result.stdout ?? '').trim().split(/\r?\n/).find((line) => line.trim())?.slice(0, 300)
    || 'sem detalhes';
  return engineError(
    `Claude Code falhou (código ${result.exitCode ?? result.code ?? 'desconhecido'}): ${detail}`,
    'AGENT_EXECUTION_ERROR',
  );
}

function claudeTokens(stats) {
  if (!isTokenCount(stats?.input_tokens)) return undefined;
  const read = isTokenCount(stats.cache_read_input_tokens) ? stats.cache_read_input_tokens : 0;
  const written = isTokenCount(stats.cache_creation_input_tokens) ? stats.cache_creation_input_tokens : 0;
  return tokenUsage(stats.input_tokens + read + written, stats.output_tokens, read);
}

function readTurn(stdout) {
  let result;
  let lastMessage;
  const quotas = new Map();
  for (const event of jsonLines(stdout)) {
    if (event.type === 'assistant' && event.parent_tool_use_id == null && claudeTokens(event.message?.usage)) {
      lastMessage = event.message;
    }
    if (event.type === 'rate_limit_event') {
      const { utilization, status, resetsAt, rateLimitType } = event.rate_limit_info ?? {};
      const remaining = utilization >= 0 && utilization <= 1 && typeof utilization === 'number'
        ? (1 - utilization) * 100 : status === 'rejected' ? 0 : undefined;
      if (remaining !== undefined) {
        const name = typeof rateLimitType === 'string' ? rateLimitType : 'Claude Code';
        quotas.set(name, { label: name, remaining, resetsAt });
      }
    }
    if (event.type === 'result') result = event;
  }
  const usage = claudeTokens(result?.usage);
  const window = Object.hasOwn(result?.modelUsage ?? {}, lastMessage?.model)
    ? result.modelUsage[lastMessage.model]?.contextWindow : undefined;
  const messageUsage = claudeTokens(lastMessage?.usage);
  if (usage && messageUsage && isTokenCount(window) && window > 0) {
    usage.context = { used: messageUsage.input + messageUsage.output, limit: window };
  }
  return { result, usage, quotas: [...quotas.values()], actualModel: lastMessage?.model };
}

async function checkClean(worktree, timeout) {
  const result = await runProcess(
    'git', ['--no-pager', '-c', 'core.pager=cat', 'status', '--porcelain=v1', '--untracked-files=all', '--ignored=matching'],
    { cwd: worktree, timeout, env: gitEnvironment() },
  );
  if (!result.success) {
    throw engineError('não foi possível verificar a worktree após a execução.', 'AGENT_EXECUTION_ERROR');
  }
  return result.stdout.split(/\r?\n/).filter((line) => line.trim()).slice(0, 20);
}

async function safeAudit(entry, cwd) {
  try {
    await appendAudit(entry, { cwd });
  } catch {
    // Auditoria nunca mascara o erro original.
  }
}

export class ClaudeCodeAdapter {
  constructor() {
    this.name = 'Claude Code';
    this.command = 'claude';
  }

  async run(task, { cwd = process.cwd(), context, timeout = 300000, cancelSignal, onProgress, run = runProcess } = {}) {
    if (!context) throw engineError('contexto do agent ausente.', 'AGENT_EXECUTION_ERROR');
    if (isClaudeWriteContext(context)) {
      throw policyError(
        'Claude Code com escrita ainda indisponível: use perfil read-only (filesystem e Git local).',
        'AGENT_POLICY_UNSUPPORTED',
      );
    }
    if (typeof context.runtime?.timeout === 'number') timeout = context.runtime.timeout;

    const prompt = buildClaudePrompt(context, task);
    const tag = `${String(context.agent).slice(0, 52)}-ask-${randomBytes(3).toString('hex')}`;
    const created = await createWorktree(tag, { cwd, base: context.gitBase });
    const worktree = resolve(cwd, created.path);
    const base = {
      agent: context.agent, engine: 'claude', model: context.model ?? null,
      sandbox: 'plan', approval: 'deny',
      worktree: created.path, branch: created.branch,
    };
    const started = Date.now();

    try {
      const args = buildClaudeArgs({ prompt, model: context.model, progress: Boolean(onProgress) });
      const onStdoutLine = onProgress && ((line) => {
        const [message] = jsonLines(line);
        if (message?.type !== 'stream_event' || message.parent_tool_use_id != null) return;
        const { event } = message;
        if (event?.type === 'message_start') onProgress({ type: 'thinking' });
        if (event?.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
          onProgress({ type: 'working' });
        }
        // Os deltas de pensamento e saída bruta não são repassados ao chat.
      });
      const result = await run(this.command, args, {
        cwd: worktree, timeout, env: claudeEnv(), cancelSignal, onStdoutLine,
      });
      const durationMs = Date.now() - started;
      if (result.timedOut || result.code === 'COMMAND_TIMEOUT') {
        throw engineError(`Claude Code excedeu o timeout de ${timeout} ms.`, 'AGENT_TIMEOUT');
      }
      if (result.code === 'COMMAND_NOT_FOUND') {
        throw engineError('binário claude não encontrado no PATH.', 'AGENT_BINARY_NOT_FOUND');
      }
      if (result.code === 'COMMAND_CANCELED' || result.isCanceled) {
        throw engineError('execução cancelada.', 'COMMAND_CANCELED');
      }
      const turn = readTurn(result.stdout);
      if (!result.success || turn.result?.is_error) {
        throw Object.assign(classifyFailure({
          ...result, stdout: [turn.result?.result, ...(Array.isArray(turn.result?.errors) ? turn.result.errors : [])]
            .filter(Boolean).join('\n') || result.stdout,
        }), { quotas: turn.quotas });
      }

      let output = typeof turn.result?.result === 'string' ? turn.result.result : '';
      if (!output.trim()) throw engineError('Claude Code retornou resposta vazia.', 'AGENT_EXECUTION_ERROR');
      if (output.length > ANSWER_LIMIT) {
        output = output.slice(0, ANSWER_LIMIT) + '\n…[resposta truncada em 32 KiB]';
      }

      const dirty = await checkClean(worktree, timeout);
      if (dirty.length) {
        await safeAudit({
          ...base, status: 'policy-violation', durationMs,
          exitCode: result.exitCode ?? 0, changedFiles: dirty, cleaned: false,
        }, cwd);
        throw policyError(
          `Claude Code modificou a worktree apesar do modo plan; resposta descartada e worktree preservada para auditoria: ${created.path} (${dirty.slice(0, 5).join(', ')})`,
        );
      }

      const cleaned = await this.cleanup(cwd, created, timeout);
      await safeAudit({
        ...base, status: 'completed', durationMs, exitCode: 0,
        answerBytes: Buffer.byteLength(output), cleaned,
      }, cwd);
      return {
        success: true, output, ...base, cleaned, durationMs,
        usage: turn.usage, quotas: turn.quotas, actualModel: turn.actualModel,
      };
    } catch (error) {
      if (error.code === 'GIT_POLICY_DENIED') throw error;
      let cleaned = false;
      try {
        const dirty = await checkClean(worktree, timeout);
        if (!dirty.length) cleaned = await this.cleanup(cwd, created, timeout);
      } catch {
        cleaned = false;
      }
      await safeAudit({
        ...base, status: 'failed', code: error.code ?? 'UNKNOWN',
        message: String(error.message).slice(0, 300), cleaned,
      }, cwd);
      if (!cleaned) error.message += ` Worktree preservada em: ${created.path}`;
      throw error;
    }
  }

  async cleanup(cwd, created, timeout) {
    try {
      await removeWorktree(created.name, { cwd });
      await removeWorktreeBranch(created.branch, { cwd, timeout });
      return true;
    } catch {
      return false;
    }
  }
}
