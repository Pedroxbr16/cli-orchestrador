import { listMemory, redact } from '../memory/memory-manager.js';
import { loadConfig } from '../config/loader.js';
import { AgentManager } from './agent-manager.js';
import { inheritedSkills, loadAgent } from './agent-loader.js';
import { buildAgentContext } from './agent-context.js';
import { assertAgentContextExecution } from '../permissions/permission-manager.js';
import { requireAccess } from '../permissions/policies.js';
import { listDocuments, selectDocuments } from '../knowledge/knowledge-manager.js';
import { searchDocuments } from '../knowledge/retriever.js';
import { automaticKnowledgeDocuments, extractAgentKnowledge, persistAgentKnowledge } from '../knowledge/agent-knowledge.js';
import { appendAudit } from '../logger/audit.js';
import { compactChatTurn, LATEST_TURN, sameChatProfile, selectChatHistory } from '../orchestrator/chat-context.js';

export async function prepareAgentRun({ agent, prompt, knowledgeQuery = prompt, cwd = process.cwd() }) {
  const config = await loadConfig({ cwd });
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('O prompt não pode estar vazio.');
  requireAccess(config.permissions.filesystem, false, 'filesystem');
  const resolved = await new AgentManager().resolveAgent(agent ?? config.agents.default, { cwd });
  const definition = resolved.definition ?? {
    name: resolved.adapter.command, engine: resolved.adapter.command, role: 'general',
    promptText: '', permissions: {}, skills: [], knowledge: [], knowledgeWrite: 'disabled',
  };
  const context = buildAgentContext(definition, prompt, config);
  const profiles = await Promise.all([...new Set(definition.useSkillsFrom)].map((name) => {
    if (name === definition.name) throw new Error('Um perfil não pode herdar suas próprias skills.');
    return loadAgent(name, { cwd });
  }));
  context.skills = inheritedSkills(definition, profiles);
  context.skillGuides = profiles.map(({ name, promptText }) => ({ name, promptText }));
  const sources = [...new Set([...definition.knowledge, ...profiles.flatMap(({ knowledge }) => knowledge)])];
  const automaticEnabled = context.knowledgeWrite !== 'disabled' &&
    context.permissions.filesystem !== 'disabled';
  if (sources.length || automaticEnabled) {
    if (sources.length) {
      requireAccess(context.permissions.filesystem, false, 'filesystem do agent');
    }
    const allDocuments = await listDocuments({ cwd });
    const selected = sources.length
      ? selectDocuments(allDocuments, sources, config, cwd)
      : [];
    const combined = new Map(selected.map((document) => [document.id, document]));
    if (automaticEnabled) {
      for (const document of automaticKnowledgeDocuments(allDocuments, definition.name)) {
        combined.set(document.id, document);
      }
    }
    const documents = [...combined.values()];
    context.knowledge = {
      requested: sources,
      automatic: automaticEnabled,
      loaded: true,
      sources: documents.map(({ id }) => id),
      snippets: searchDocuments(documents, knowledgeQuery, { task: true }),
      trust: 'reference-data',
    };
  } else {
    context.knowledge = {
      requested: sources,
      automatic: false,
      loaded: true,
      sources: [],
      snippets: [],
      trust: 'reference-data',
    };
  }
  context.memory = { entries: [], trust: 'reference-data' };
  if (context.permissions.filesystem !== 'disabled') {
    context.memory.entries = (await listMemory({ cwd, limit: 5 })).map((entry) => ({
      ...entry, text: entry.text.slice(0, 600),
      ...(entry.solution ? { solution: entry.solution.slice(0, 300) } : {}),
    }));
  }
  return { context, adapter: resolved.adapter };
}

export async function runAgent(options) {
  const prepared = await prepareAgentRun(options);
  const previous = options.previousTurn;
  const { context } = prepared;
  if (options.gitBase) context.gitBase = options.gitBase;
  if (options.previous) context.previous = options.previous;
  if (options.knowledgeWrite === false) context.knowledgeWrite = 'disabled';
  if (options.terminalMarkdown) context.terminalMarkdown = true;
  if (sameChatProfile(previous, context)) {
    context.conversation = compactChatTurn(previous, LATEST_TURN);
  }
  if (options.chatContext) {
    const { requests, olderTurns = [], proposal, lastCheck, appliedFiles } = options.chatContext;
    const history = selectChatHistory(olderTurns, context);
    const relevant = requests.filter(({ engine, model, task }) => engine === context.engine &&
      (engine !== 'opencode' || model?.split('/', 1)[0] === context.model?.split('/', 1)[0]) &&
      !history.some((turn) => turn.task === task));
    if (context.conversation && relevant.at(-1)?.task === redact(previous.task).slice(0, 500)) relevant.pop();
    const state = {
      requests: relevant.length ? relevant.map(({ task }) => task) : undefined,
      history: history.length ? history : undefined,
      proposal, lastCheck, appliedFiles,
    };
    if (Object.values(state).some((value) => value !== undefined)) context.chatState = state;
  }
  return executeAgentRun(prepared, options);
}

export async function executeAgentRun({ adapter, context }, { cwd, cancelSignal, onProgress } = {}) {
  assertAgentContextExecution(adapter.name, context.permissions);
  const result = await adapter.run(context.task, { cwd, context, cancelSignal, onProgress });
  const extracted = extractAgentKnowledge(result.output, {
    mode: context.knowledgeWrite,
  });
  const knowledge = { written: [], errors: [...extracted.errors] };
  if (extracted.entries.length) {
    try {
      knowledge.written = await persistAgentKnowledge(extracted.entries, {
        cwd,
        agent: context.agent,
      });
      try {
        await appendAudit({
          agent: context.agent,
          engine: context.engine,
          status: 'knowledge-written',
          documents: knowledge.written,
        }, { cwd });
      } catch {
        // A resposta e o knowledge gravado não são perdidos por falha de auditoria.
      }
    } catch (error) {
      knowledge.errors.push(String(error.message).slice(0, 300));
    }
  }
  return {
    ...result,
    engine: context.engine,
    model: result.model ?? context.model,
    output: extracted.output || (knowledge.written.length ? 'Conhecimento registrado.' : result.output),
    knowledge,
  };
}
