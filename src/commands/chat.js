import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Chalk } from 'chalk';
import ora from 'ora';
import { runAgent } from '../agents/agent-runner.js';
import { routeTask } from '../orchestrator/router.js';
import { loadConfig } from '../config/loader.js';
import { requireAccess } from '../permissions/policies.js';
import { AgentManager } from '../agents/agent-manager.js';
import { listAgents } from '../agents/agent-loader.js';
import { agentOptionsCommand, agentPermissionsCommand, updateAgentCommand } from './agent.js';
import { listWorktrees, createWorktree, removeWorktree } from '../git/worktree.js';
import { applyProposal, extractProposal } from '../git/apply-proposal.js';
import { BUNDLED_PROFILES, initCommand } from './init.js';
import { createChatUsage } from '../terminal/chat-usage.js';
import { createChatView } from '../terminal/chat-view.js';
import { createComposer } from '../terminal/composer.js';
import { terminalText } from '../terminal/markdown.js';
import { terminalTheme } from '../terminal/theme.js';
import { checkFeedback, checkMakeBase, prepareMake, testMake } from '../orchestrator/make.js';
import { consumeProposal, listProposals, readProposal, saveProposal } from '../orchestrator/proposal-store.js';
import { listConversations, readConversation, saveConversation } from '../orchestrator/conversation-store.js';
import { compactChatTurn, OLDER_TURN, OLDER_TURN_LIMIT } from '../orchestrator/chat-context.js';
import { appendAudit } from '../logger/audit.js';
import { redact } from '../memory/memory-manager.js';
import { codexModels } from '../agents/adapters/codex-quotas.js';
import { openCodeModels } from '../agents/adapters/opencode.js';
import { PROVIDERS, launchProviderLogin, providerLogin, providerStatuses } from './connect.js';

// Histórico persistente do REPL: últimas linhas, sem segredos além do que o
// próprio usuário digitou. Falha de persistência nunca interrompe a sessão.
const HISTORY_FILE = '.oraculo/chat-history';
const HISTORY_LIMIT = 200;
const MULTILINE_HISTORY = '\u001e';
const COMMANDS = [
  ['/menu', 'abre o menu de atalhos'],
  ['/connect [provedor]', 'verifica conexões e abre o login oficial do provedor'],
  ['/models [perfil]', 'escolhe o modelo de um perfil'],
  ['/new', 'começa outra conversa sem carregar o contexto anterior'],
  ['/clear', 'começa outra conversa (atalho para /new)'],
  ['/context', 'mostra o contexto disponível para o próximo turno'],
  ['/salvar', 'guarda localmente o contexto desta conversa'],
  ['/resume [id]', 'escolhe uma conversa salva neste projeto'],
  ['/help', 'esta ajuda'],
  ['/atalhos', 'mostra as teclas disponíveis no terminal'],
  ['/atividade', 'mostra as etapas e os resumos recentes da conversa'],
  ['/escolher', 'escolhe um perfil ou volta ao modo automático'],
  ['/uso', 'mostra tokens, contexto e cota do provedor'],
  ['/thinking', 'mostra ou oculta o progresso e os resumos do provedor'],
  ['/aplicar [confirmar|cancelar]', 'revisa ou aplica a última proposta de código'],
  ['/retomar [id]', 'lista ou carrega uma proposta salva para revisão'],
  ['/fazer <tarefa>', 'planeja e testa em worktree; só aplica após confirmação'],
  ['/iniciar', 'instala manualmente os perfis que estiverem faltando'],
  ['/rota [--semantica] <tarefa>', 'explica o perfil escolhido e, se solicitado, consulta o classificador'],
  ['/agents', 'lista perfis, engines, modelos e permissões'],
  ['/agent [nome]', 'mostra o agente atual ou troca de agente'],
  ['/agent options', 'lista engines e formatos de modelo'],
  ['/agent config <nome> [engine|model|effort] [valor]', 'consulta ou altera o perfil'],
  ['/permissions [agente] [campo] [valor]', 'consulta ou altera permissões'],
  ['/worktrees', 'lista worktrees'],
  ['/worktree create <nome> [branch]', 'cria uma worktree'],
  ['/worktree remove <nome>', 'remove uma worktree limpa'],
  ['/sair', 'encerra (Ctrl+D também encerra)'],
];
const SHORTCUTS = [
  ['/escolher', 'Escolher agente'],
  ['/agents', 'Ver perfis e permissões'],
  ['/worktrees', 'Ver worktrees'],
  ['/help', 'Abrir a ajuda'],
  ['/uso', 'Ver tokens e cota'],
  ['/iniciar', 'Instalar perfis faltantes'],
  ['/connect', 'Conectar provedores'],
  ['/models', 'Escolher modelo'],
  ['/new', 'Nova conversa'],
  ['/sair', 'Encerrar a sessão'],
];
const RESERVED_TARGETS = ['auto', 'options', 'config'];
const MODEL_ID = /^[a-z0-9][a-z0-9._:/@-]{0,199}$/i;
const APPLY_REQUEST = /^(?:aplique|aplicar)(?: (?:as alterações|as mudanças|a proposta|isso|agora))?[.!]?$/i;
const APPLY_STATUS = /^(?:j[aá] )?aplicou(?: (?:as alterações|as mudanças|a proposta|isso))?\??$/i;
const modelCatalogs = { codex: codexModels, opencode: openCodeModels };
const paletteActions = COMMANDS.map(([usage, label]) => {
  const [command] = usage.split(/ [<\[]/, 1);
  const insert = usage.startsWith(`${command} <`);
  return { command: insert ? `${command} ` : command, insert, label, showCommand: true };
});

async function completeCommand(line, cwd) {
  if (!line.startsWith('/')) return [[], line];
  const candidates = COMMANDS.map(([usage]) => usage.split(/ [<\[]/, 1)[0]);
  if (line.startsWith('/connect ')) {
    candidates.push(...Object.keys(PROVIDERS).map((id) => `/connect ${id}`));
  }
  if (/^\/(agent|permissions) [a-z0-9-]*$/.test(line)) {
    const prefix = line.slice(0, line.indexOf(' ') + 1);
    const selectingAgent = prefix === '/agent ';
    if (selectingAgent) candidates.push('/agent auto');
    try {
      for (const { name, agent } of await listAgents({ cwd })) {
        if (agent && !(selectingAgent && RESERVED_TARGETS.includes(name))) candidates.push(prefix + name);
      }
    } catch {
      // Ainda oferece os comandos fixos se a pasta de perfis não puder ser lida.
    }
  }
  return [candidates.filter((candidate) => candidate.startsWith(line)), line];
}

async function loadHistory(cwd) {
  try {
    const text = await readFile(join(cwd, HISTORY_FILE), 'utf8');
    return text.split('\n').flatMap((line) => {
      if (!line.startsWith(MULTILINE_HISTORY)) return line.trim() ? [line.trim()] : [];
      try {
        const restored = JSON.parse(line.slice(MULTILINE_HISTORY.length));
        return typeof restored === 'string' && restored.trim() ? [restored] : [];
      } catch {
        return [];
      }
    }).slice(-HISTORY_LIMIT);
  } catch {
    return null;
  }
}

async function saveHistory(cwd, lines) {
  const trimmed = lines.slice(-HISTORY_LIMIT).map((line) =>
    /[\r\n]/.test(line) || line.startsWith(MULTILINE_HISTORY) ? MULTILINE_HISTORY + JSON.stringify(line) : line);
  await mkdir(join(cwd, '.oraculo'), { recursive: true, mode: 0o700 });
  await writeFile(join(cwd, HISTORY_FILE), trimmed.length ? trimmed.join('\n') + '\n' : '', { mode: 0o600 });
}

// Interface interativa no estilo dos CLIs dos engines: loop pergunta-resposta
// sobre o MESMO funil do ask (roteamento, permissões, bloqueio, auditoria).
// Nada aqui executa por conta própria; cada turno chama runAgent.
export async function chatCommand({ agent, auto = false, cwd = process.cwd(), input = process.stdin, output = process.stdout } = {}) {
  if (agent && auto) throw new Error('Use --auto sem agente explícito, ou informe o agente sem --auto.');
  // Sem agente explícito, o chat trabalha no modo automático. A interface
  // pública conhece apenas perfis; engines são detalhes internos dos adapters.
  auto = auto || !agent;
  // Anexa ao input ANTES de qualquer await: dados de pipe que chegam
  // durante o setup são enfileirados pelo iterador em vez de perdidos.
  const pretty = Boolean(output.isTTY);
  const interactive = pretty && Boolean(input.isTTY);
  const richTerminal = interactive && process.env.TERM !== 'dumb' && typeof input.setRawMode === 'function' &&
    typeof output.cursorTo === 'function' && typeof output.clearScreenDown === 'function' &&
    output.columns >= 20 && output.rows >= 10;
  const lineInput = richTerminal ? new PassThrough() : input;
  const rl = readline.createInterface({
    input: lineInput, output, terminal: interactive, historySize: HISTORY_LIMIT,
    completer: (line, done) => {
      completeCommand(line, cwd).then((result) => done(null, result), done);
    },
  });
  const lines = rl[Symbol.asyncIterator]();
  let closed = false;
  rl.once('close', () => { closed = true; });
  let running = null;
  let menu = null;
  rl.on('SIGINT', () => {
    if (running) {
      running.abort();
      return;
    }
    menu = null;
    if (rl.line) {
      rl.write(null, { ctrl: true, name: 'e' });
      rl.write(null, { ctrl: true, name: 'u' });
    }
    output.write('\n');
    rl.prompt(true);
  });
  const manager = new AgentManager();
  const chalk = new Chalk({ level: pretty && !Object.hasOwn(process.env, 'NO_COLOR') ? undefined : 0 });
  const say = (line = '') => output.write(line + '\n');
  const theme = terminalTheme(chalk);
  const { accent } = theme;
  const view = createChatView({ output, chalk, theme, pretty, interactive, say });
  let usage = createChatUsage();
  let showThinking = true;
  const composer = richTerminal ? createComposer({
    input, output, lineInput, rl, chalk, theme, historyLimit: HISTORY_LIMIT,
    actions: paletteActions,
    busy: () => Boolean(running),
    interrupt: () => running?.abort(),
  }) : null;
  const heading = (label) => {
    if (pretty) say();
    say(pretty ? `  ${accent('──')} ${chalk.bold(label)}` : label);
  };
  const showMenu = (title, items) => {
    if (composer) {
      composer.menu(title, items);
      return;
    }
    menu = items;
    heading(title);
    for (const [index, [, label]] of items.entries()) {
      say(`  ${accent(`${index + 1}.`)} ${label}`);
    }
    say(`  ${accent('0.')} Voltar à conversa`);
    say(chalk.dim('  Digite o número e pressione Enter.'));
    if (pretty) say();
  };
  const describe = async (name) => {
    try {
      const resolved = await manager.resolveAgent(name, { cwd });
      if (!resolved.definition) {
        throw new Error('use um perfil definido em agents/, não o nome de um engine.');
      }
      return name;
    } catch (error) {
      throw new Error(`Agente "${name}" não encontrado ou inválido: ${error.message}`);
    }
  };
  let current = null;
  let turns = 0;
  let config = null;
  let welcomeVisible = true;
  let previousTurn;
  let pendingPatch;
  let lastApplied;
  let lastCheck;
  const activity = [];
  const recordActivity = (detail) => {
    const text = terminalText(detail).replace(/\s+/g, ' ').trim().slice(0, 280);
    if (!text || activity.at(-1)?.text === text) return;
    activity.push({ time: Date.now(), text });
    if (activity.length > 14) activity.shift();
  };
  const recentRequests = [];
  const olderTurns = [];
  const chatContext = () => ({
    requests: recentRequests,
    olderTurns,
    lastCheck,
    appliedFiles: lastApplied,
    proposal: pendingPatch && {
      id: pendingPatch.id,
      status: pendingPatch.approval ? 'reviewed' : pendingPatch.tested ? 'tested' : 'proposed',
      files: pendingPatch.baseline?.paths,
    },
  });
  const proposalEvent = (id, event, details = {}) => {
    const label = {
      proposed: 'Diff proposto', checking: 'Validando diff em worktree',
      passed: 'Testes passaram na worktree', failed: 'Fluxo da proposta falhou',
      retrying: 'Solicitada uma correção do diff', reviewed: 'Diff revisado · aguardando confirmação',
      applied: 'Diff aplicado ao checkout', discarded: 'Proposta descartada', resumed: 'Proposta retomada',
    }[event];
    if (label) recordActivity(label);
    return appendAudit({ id, workflow: 'proposal', event, ...details }, { cwd }).catch(() => {});
  };
  const releaseProposal = async () => {
    if (pendingPatch && !pendingPatch.stored) await proposalEvent(pendingPatch.id, 'discarded');
    pendingPatch = undefined;
  };
  const resetConversation = async () => {
    await releaseProposal();
    previousTurn = undefined;
    lastApplied = undefined;
    lastCheck = undefined;
    recentRequests.length = 0;
    olderTurns.length = 0;
    activity.length = 0;
    usage = createChatUsage();
    welcomeVisible = false;
  };
  const persistProposal = async (proposal) => {
    if (!config.chat?.persistProposals || proposal.stored) return;
    try {
      await saveProposal(proposal, { cwd });
      proposal.stored = true;
      await proposalEvent(proposal.id, 'saved');
      say(`Proposta salva · /retomar ${proposal.id}`);
    } catch (error) {
      say(chalk.yellow(`Proposta disponível só nesta sessão: ${terminalText(error.message)}`));
    }
  };
  const route = async (task, semantic) => {
    const report = await routeTask(task, { cwd, executableOnly: interactive, semantic, cancelSignal: running?.signal });
    const previous = report.fallback && report.candidates.find(({ agent }) => agent === previousTurn?.agent);
    return previous ? { ...report, selected: { ...previous, reasons: ['continuando a conversa'] } } : report;
  };
  const hist = [];
  try {
    config = await loadConfig({ cwd });
    if (config.permissions.filesystem === 'read-write' && (!agent || BUNDLED_PROFILES.includes(agent))) {
      try {
        if (!(await listAgents({ cwd })).length) await initCommand({ cwd, specialists: true, print: false });
      } catch (error) {
        say(chalk.yellow(`Não foi possível preparar os perfis padrão: ${terminalText(error.message)}`));
      }
    }
    current = agent ?? null;
    if (current) await describe(current);

    if (!pretty) {
      say(chalk.bold('Oraculo chat') + ' — comandos: /help, /agents, /agent [nome], /permissions, /worktrees, /sair.');
      say(current ? `Agente: ${chalk.cyan(current)}` : 'Agente: auto (roteado por mensagem).');
    } else {
      view.welcome(basename(cwd) || 'projeto', current, richTerminal);
    }

    // Histórico da sessão anterior; ausência de arquivo é normal na 1ª sessão.
    // Array próprio (ordem cronológica): o readline só registra com TTY.
    hist.push(...((await loadHistory(cwd)) ?? []));
    if (interactive) rl.history.push(...[...hist].reverse());
    composer?.activate();
    for (;;) {
      const label = menu ? 'opção' : (current ?? 'auto');
      let promptProfile = current ? undefined : previousTurn;
      let resolvedProfile;
      if (pretty) {
        const prompt = `  ${accent('❯')} ${chalk.bold(label)} ${chalk.dim('·')} `;
        if (current && !closed) {
          const { definition } = await manager.resolveAgent(current, { cwd }).catch(() => ({}));
          resolvedProfile = definition;
          promptProfile = definition;
          if (definition && previousTurn?.agent === current && previousTurn.engine === definition.engine &&
              previousTurn.model === (definition.model ?? null)) {
            promptProfile = { ...definition, actualModel: previousTurn.actualModel };
          }
        }
        const renderStatus = () => view.composerStatus(promptProfile, {
          automatic: !current, proposal: pendingPatch, rich: richTerminal && !menu,
        });
        if (interactive && !closed) {
          if (composer) composer.prompt(prompt, renderStatus, view.profileFields(promptProfile, !current));
          else if (!closed) {
            renderStatus();
            rl.setPrompt(prompt);
            rl.prompt(true);
          }
        } else if (!interactive) {
          renderStatus();
          output.write(prompt);
        }
      } else {
        output.write(`oraculo/${label}> `);
      }
      const next = await lines.next();
      if (next.done) break;
      let text = String(composer ? composer.take(next.value) : next.value ?? '').trim();
      if (!text) continue;
      if (menu && /^\d+$/.test(text)) {
        const choice = Number(text);
        if (choice === 0) {
          menu = null;
          continue;
        }
        if (!menu[choice - 1]) {
          say(chalk.yellow(`Escolha um número de 0 a ${menu.length}.`));
          continue;
        }
        [text] = menu[choice - 1];
      }
      menu = null;
      if (['/sair', '/exit', '/quit'].includes(text)) break;
      if (text === '/menu') {
        showMenu('Menu de atalhos', SHORTCUTS);
        continue;
      }
      if (text === '/atividade') {
        view.activityLog(activity);
        continue;
      }
      if (text === '/atalhos') {
        view.shortcuts(richTerminal);
        continue;
      }
      if (text === '/context') {
        view.context({ current, previousTurn, olderTurns, requests: recentRequests, pendingPatch, lastCheck, lastApplied },
          usage.last?.usage?.context);
        continue;
      }
      if (text === '/salvar') {
        if (!previousTurn) {
          say('Envie uma tarefa e aguarde a resposta antes de salvar o contexto.');
          continue;
        }
        try {
          const id = await saveConversation(previousTurn, { cwd, requests: recentRequests, olderTurns });
          say(`Conversa salva · /resume ${id}`);
        } catch (error) {
          say(chalk.red(`Não foi possível salvar a conversa: ${terminalText(error.message)}`));
        }
        continue;
      }
      if (text === '/resume' || text.startsWith('/resume ')) {
        try {
          const id = text.slice('/resume'.length).trim();
          if (!id) {
            const entries = await listConversations({ cwd });
            if (!entries.length) say('Nenhuma conversa salva neste projeto. Use /salvar para guardar o contexto.');
            else showMenu('Retomar conversa', entries.map(({ id, time }) =>
              [`/resume ${id}`, `${new Date(time).toLocaleString('pt-BR')} · ${id}`]));
            continue;
          }
          const saved = await readConversation(id, { cwd });
          await resetConversation();
          previousTurn = saved.turn;
          recentRequests.push(...saved.requests);
          olderTurns.push(...saved.olderTurns);
          recordActivity(`Conversa retomada · último turno: ${previousTurn.agent}`);
          say(`Conversa retomada · último turno: ${previousTurn.agent}. Digite sua próxima mensagem ou use /context.`);
        } catch (error) {
          say(chalk.red(`Não foi possível retomar a conversa: ${terminalText(error.message)}`));
        }
        continue;
      }
      if (text === '/thinking') {
        showThinking = !showThinking;
        say(showThinking ? 'Thinking visível neste chat.' : 'Thinking oculto neste chat.');
        continue;
      }
      if (text === '/new' || text === '/clear') {
        await resetConversation();
        view.clearScreen();
        say('Nova conversa · contexto e contador reiniciados.');
        continue;
      }
      if (text === '/retomar' || text.startsWith('/retomar ')) {
        try {
          let id = text.slice('/retomar'.length).trim();
          if (!id) {
            const ids = await listProposals({ cwd });
            if (ids.length !== 1) {
              say(ids.length ? 'Propostas disponíveis:' : 'Não há propostas salvas pendentes.');
              for (const saved of ids) say(`  /retomar ${saved}`);
              continue;
            }
            [id] = ids;
          }
          const saved = await readProposal(id, { cwd });
          await releaseProposal();
          pendingPatch = { ...saved, stored: true };
          if (saved.tested) lastCheck = {
            proposalId: id, status: 'passed', base: saved.tested.base, files: saved.baseline.paths,
          };
          await proposalEvent(id, 'resumed');
          say(`Proposta retomada${saved.tested ? ' (testada em worktree)' : ''}. Digite /aplicar para revisar.`);
        } catch (error) {
          say(chalk.red(`Não foi possível retomar: ${terminalText(error.message)}`));
        }
        continue;
      }
      let make;
      if (text === '/fazer' || text.startsWith('/fazer ')) {
        const task = text.slice('/fazer'.length).trim();
        if (!task) {
          say('Uso: /fazer <tarefa>. Testa a proposta em worktree com workflow.test.');
          continue;
        }
        try {
          make = { ...await prepareMake({ cwd }), task };
          await releaseProposal();
          lastCheck = undefined;
          await proposalEvent(make.id, 'started', { base: make.base });
          say(`1/3 · Planejando. O teste configurado é: ${make.argv.map((arg) => JSON.stringify(arg)).join(' ')}`);
        } catch (error) {
          say(chalk.red(`Não foi possível iniciar /fazer: ${error.message}`));
          continue;
        }
      }
      if (!make && APPLY_STATUS.test(text)) {
        if (pendingPatch) say('O diff mais recente está pendente. Digite /aplicar para revisar.');
        else if (lastApplied) say(`O último diff foi aplicado ao checkout: ${lastApplied.map(terminalText).join(', ')}.`);
        else say('Nenhum diff foi aplicado pelo Oraculo nesta conversa.');
        continue;
      }
      const applyRequest = !make && (text === '/aplicar' || APPLY_REQUEST.test(text));
      let generatingPatch = false;
      if (applyRequest || (!make && text.startsWith('/aplicar '))) {
        if (text === '/aplicar cancelar') {
          try {
            if (pendingPatch?.stored) await consumeProposal(pendingPatch.id, { cwd });
            if (pendingPatch) await proposalEvent(pendingPatch.id, 'discarded');
            pendingPatch = undefined;
            say('Proposta descartada.');
          } catch (error) {
            say(chalk.red(`Não foi possível descartar: ${terminalText(error.message)}`));
          }
          continue;
        }
        if (text === '/aplicar confirmar' && !pendingPatch?.approval) {
          say('Revise o diff com /aplicar antes de confirmar.');
          continue;
        }
        if (!applyRequest && text !== '/aplicar confirmar') {
          say('Uso: /aplicar [confirmar|cancelar]');
          continue;
        }
        if (!pendingPatch) {
          if (!previousTurn) {
            say('Não há proposta nesta conversa. Descreva a alteração que você quer fazer.');
            continue;
          }
          generatingPatch = true;
          say('A proposta anterior é só texto. Vou pedir um diff verificável antes de solicitar sua confirmação.');
        } else {
          const confirm = text === '/aplicar confirmar';
          const { id, diff, tested, baseline, approval, stored } = pendingPatch;
          running = new AbortController();
          try {
            const cancelSignal = running.signal;
            if (tested) await checkMakeBase({ cwd, timeout: tested.timeout, expected: tested, cancelSignal });
            if (confirm) {
              const { paths } = await applyProposal(diff, {
                cwd, approval, cancelSignal,
                beforeApply: stored ? async () => {
                  await consumeProposal(id, { cwd });
                  pendingPatch = undefined;
                  await proposalEvent(id, 'consumed');
                } : undefined,
              });
              lastApplied = paths;
              pendingPatch = undefined;
              await proposalEvent(id, 'applied', { patchHash: approval.patchHash, fileCount: paths.length });
              say(`Diff aplicado ao checkout: ${paths.map(terminalText).join(', ')}.`);
              if (previousTurn) previousTurn.answer =
                `O Oraculo aplicou o diff após confirmação. Arquivos modificados: ${paths.join(', ')}.\n${previousTurn.answer}`;
            } else {
              const review = await applyProposal(diff, { cwd, baseline, cancelSignal });
              view.answer('```diff\n' + diff + '```', 'Revisar alterações', { review: true });
              say(`Arquivos: ${review.paths.map(terminalText).join(', ')}`);
              say(`Digite ${theme.activity('/aplicar confirmar')} para escrever no checkout ou ${accent('/aplicar cancelar')} para descartar.`);
              pendingPatch.approval = review;
              pendingPatch.baseline ??= review;
              await proposalEvent(id, 'reviewed', { patchHash: review.patchHash, fileCount: review.paths.length });
              await persistProposal(pendingPatch);
            }
          } catch (error) {
            if (pendingPatch) pendingPatch.approval = undefined;
            await proposalEvent(id, running.signal.aborted ? 'canceled' : 'rejected', { stage: confirm ? 'apply' : 'review' });
            say(chalk.red(`Não foi possível ${confirm ? 'aplicar' : 'validar'} o diff: ${terminalText(error.message)}`));
          } finally {
            running = null;
          }
          continue;
        }
      }
      if (text === '/models' || text.startsWith('/models ')) {
        const profile = text.slice('/models'.length).trim() || current || previousTurn?.agent;
        try {
          if (!profile) {
            const agents = (await listAgents({ cwd })).filter(({ agent }) => agent);
            if (agents.length) showMenu('Modelos · escolha o perfil', agents.map(({ name, agent }) =>
              [`/models ${name}`, `${name} · ${agent.engine} · ${agent.model ?? 'padrão'}`]));
            else say('Nenhum perfil disponível para escolher um modelo.');
          } else {
            const { definition } = await manager.resolveAgent(profile, { cwd });
            if (!definition) throw new Error('Escolha um perfil definido em agents/.');
            let models = [];
            const engineOptions = agentOptionsCommand({ print: false }).engines.find(({ id }) => id === definition.engine);
            if (Object.hasOwn(modelCatalogs, definition.engine)) {
              if (composer) say(chalk.dim('Consultando modelos… Esc cancela.'));
              running = new AbortController();
              try {
                models = await modelCatalogs[definition.engine](
                  AbortSignal.any([running.signal, AbortSignal.timeout(4000)]));
              } catch {
                // Mantém a troca para o padrão e a opção de informar o ID manualmente.
              }
              if (running.signal.aborted) continue;
            } else {
              models = engineOptions.models.filter((id) => id !== 'default' && MODEL_ID.test(id)).map((id) => ({ id }));
            }
            const candidates = new Map([['default', 'Padrão do provedor']]);
            for (const { id, label } of models) {
              if (typeof id === 'string' && MODEL_ID.test(id) && id !== 'default') {
                candidates.set(id, typeof label === 'string' && label !== id ? `${label} · ${id}` : id);
              }
            }
            if (definition.model && MODEL_ID.test(definition.model) && !candidates.has(definition.model)) {
              candidates.set(definition.model, definition.model);
            }
            if (!models.length) say(`Catálogo indisponível. Para informar um ID: /agent config ${profile} model <id>`);
            showMenu(`Modelos · ${profile} · salva no perfil`, [...candidates].map(([id, label]) =>
              [`/agent config ${profile} model ${id}`, label + (id === (definition.model ?? 'default') ? ' (atual)' : '')]));
          }
        } catch (error) {
          say(chalk.red(`Erro: ${error.message}`));
        } finally {
          running = null;
        }
        continue;
      }
      if (text === '/connect') {
        if (composer) say(chalk.dim('Verificando conexões… Esc cancela.'));
        running = new AbortController();
        try {
          const providers = await providerStatuses(running.signal);
          if (!running.signal.aborted) {
            showMenu('Conectar provedores', providers.map(({ id, label, status }) =>
              [`/connect ${id}`, `${label} — ${status}`]));
          }
        } finally {
          running = null;
        }
        continue;
      }
      if (text.startsWith('/connect ')) {
        const id = text.slice('/connect '.length).trim().toLowerCase();
        try {
          const login = providerLogin(id);
          if (!login) {
            say('Uso: /connect [codex|claude|opencode]. Não cole credenciais no chat.');
          } else if (login.hint) {
            say(login.hint);
          } else if (!interactive || closed || input !== process.stdin || output !== process.stdout) {
            say(`O login de ${login.label} precisa de um terminal interativo: ${id} ${login.args.join(' ')}`);
          } else {
            say(`Abrindo login de ${login.label}. Ao concluir ou cancelar, você volta ao Oraculo.`);
            const wasRaw = input.isRaw;
            rl.pause();
            composer?.suspend();
            const controller = new AbortController();
            const cancel = () => controller.abort();
            process.on('SIGINT', cancel);
            try {
              input.setRawMode(false);
              const result = await launchProviderLogin(id, login, controller.signal);
              if (result.code === 'ENOENT') say(chalk.yellow(`Instale o CLI ${id} para abrir o login.`));
              else if (result.exitCode === 0) say('Fluxo concluído. Digite /connect para conferir o status.');
              else say('Login não concluído. Você voltou ao Oraculo.');
            } finally {
              process.off('SIGINT', cancel);
              if (!closed) {
                input.setRawMode(wasRaw);
                rl.resume();
                composer?.activate();
              }
            }
          }
        } catch (error) {
          say(chalk.red(`Não foi possível abrir a conexão: ${error.code ?? 'erro de configuração'}.`));
        }
        continue;
      }
      if (text === '/iniciar') {
        try {
          const { created } = await initCommand({ cwd, specialists: true, print: false });
          say(created.length
            ? 'Perfis instalados. Digite sua tarefa ou abra /escolher.'
            : 'Os perfis já estão instalados. Digite sua tarefa ou abra /escolher.');
        } catch (error) {
          say(chalk.red(`Erro: ${error.message}`));
        }
        continue;
      }
      if (text === '/uso') {
        let engine = usage.last?.engine;
        try {
          if (current) engine = (await manager.resolveAgent(current, { cwd })).definition?.engine;
        } catch (error) {
          say(chalk.red(`Erro: ${error.message}`));
          continue;
        }
        running = new AbortController();
        try {
          await usage.refresh(engine, { force: true, cancelSignal: running.signal });
          if (!running.signal.aborted) view.usage(usage, engine);
        } finally {
          running = null;
        }
        continue;
      }
      if (text === '/escolher') {
        try {
          const active = (name) => current === name ? ' (ativo)' : '';
          const profiles = (await listAgents({ cwd }))
            .filter(({ name, agent }) => agent && !RESERVED_TARGETS.includes(name))
            .map(({ name }) => [`/agent ${name}`, name + active(name)]);
          showMenu('Escolher agente', [
            ['/agent auto', 'Roteamento automático' + active(null)],
            ...profiles,
          ]);
        } catch (error) {
          say(chalk.red(`Erro: ${error.message}`));
        }
        continue;
      }
      if (text === '/help' || text === '/ajuda') {
        if (pretty) heading('Comandos do chat');
        for (const [usage, description] of COMMANDS) say(`${chalk.cyan(usage)} — ${description}`);
        say('Campos: worktree, filesystem, git, git-local, git-remote e knowledge.');
        say('Valores: disabled, read-only, read-write; knowledge aceita project, global ou both.');
        say('Qualquer outra linha é enviada como tarefa ao agente atual.');
        continue;
      }
      if (text === '/rota' || text.startsWith('/rota ')) {
        const request = text.slice('/rota'.length).trim();
        const semantic = /^--semantica(?:\s|$)/.test(request);
        const task = semantic ? request.slice('--semantica'.length).trim() : request;
        if (!task) {
          say('Uso: /rota [--semantica] <tarefa>');
          continue;
        }
        if (semantic) running = new AbortController();
        try {
          const { selected, semantic: classification } = await route(task, semantic);
          say(`${accent('→')} ${selected.agent} (${selected.role}): ${selected.reasons.join('; ')}`);
          if (classification && classification !== 'selected') {
            const explanation = {
              disabled: 'classificador desativado',
              clear: 'a rota local foi suficiente',
              'candidate-limit': 'catálogo acima do limite do classificador',
              abstained: 'classificador não escolheu um perfil',
              timeout: 'classificador excedeu o tempo limite',
              unavailable: 'classificador indisponível',
              invalid: 'resposta do classificador inválida',
            };
            say(`Roteamento local · ${explanation[classification]}.`);
          }
        } catch (error) {
          say(running?.signal.aborted ? 'Roteamento cancelado.' : chalk.red(`Erro: ${error.message}`));
        } finally {
          running = null;
        }
        continue;
      }
      if (text === '/agents') {
        const entries = await listAgents({ cwd });
        if (!entries.length) say('Nenhum perfil definido em agents/.');
        for (const entry of entries) {
          if (entry.error) {
            say(chalk.red('ERRO') + ' ' + entry.name + ': ' + entry.error);
            continue;
          }
          const permissions = entry.agent.permissions;
          const worktree = permissions.filesystem === permissions.gitLocal
            ? (permissions.filesystem ?? 'project-default')
            : 'mixed';
          const selected = current === entry.name;
          const model = entry.agent.model ?? 'default';
          const effort = entry.agent.reasoningEffort ?? 'default';
          if (pretty) {
            say(`  ${selected ? accent('◆') : ' '} ${chalk.cyan(entry.name)}  ${chalk.dim(entry.agent.role)}`);
            say(chalk.dim(
              `      ${entry.agent.engine} · ${model} · effort ${effort} · worktree ${worktree} · remote ${permissions.gitRemote ?? 'project-default'} · knowledge ${entry.agent.knowledgeWrite ?? 'disabled'}`
            ));
          } else {
            say((selected ? '* ' : '  ') + entry.name +
              ' | role=' + entry.agent.role +
              ' | engine=' + entry.agent.engine +
              ' | model=' + model +
              ' | effort=' + effort +
              ' | worktree=' + worktree +
              ' | gitRemote=' + (permissions.gitRemote ?? 'project-default') +
              ' | knowledge=' + (entry.agent.knowledgeWrite ?? 'disabled'));
          }
        }
        say(pretty
          ? chalk.dim('  /agent options · /agent config <nome>')
          : 'Opções: /agent options | Configurar: /agent config <nome>');
        continue;
      }
      if (text === '/permissions' || text.startsWith('/permissions ')) {
        const parts = text.slice('/permissions'.length).trim().split(/\s+/).filter(Boolean);
        let target;
        let field;
        let value;
        if (!parts.length) {
          target = current;
        } else if (parts.length === 1) {
          target = parts[0];
        } else if (parts.length === 2 && current) {
          target = current;
          [field, value] = parts;
        } else if (parts.length === 3) {
          [target, field, value] = parts;
        }
        if (!target || (field && value === undefined)) {
          say('Uso: /permissions <agente> [worktree|filesystem|git|git-local|git-remote|knowledge] [valor]');
          continue;
        }
        try {
          const options = { cwd, print: false };
          const fields = {
            worktree: 'worktree',
            filesystem: 'filesystem',
            git: 'gitLocal',
            'git-local': 'gitLocal',
            'git-remote': 'gitRemote',
            knowledge: 'knowledgeWrite',
          };
          if (field) {
            const key = fields[field];
            if (!key) throw new Error('campo inválido.');
            options[key] = value;
          }
          const report = await agentPermissionsCommand(target, options);
          say(chalk.cyan(report.name) +
            ' | worktree=' + report.worktree +
            ' | filesystem=' + report.effectivePermissions.filesystem +
            ' | gitLocal=' + report.effectivePermissions.gitLocal +
            ' | gitRemote=' + report.effectivePermissions.gitRemote +
            ' | knowledge=' + report.knowledgeWrite);
        } catch (error) {
          say(chalk.red('Erro: ' + error.message));
        }
        continue;
      }
      if (text === '/worktrees') {
        try {
          const entries = await listWorktrees({ cwd });
          if (!entries.length) say('Nenhuma worktree encontrada.');
          for (const entry of entries) say(entry.path + ' | ' + (entry.branch ?? 'detached'));
        } catch (error) {
          say(chalk.red('Erro: ' + error.message));
        }
        continue;
      }
      if (text === '/worktree' || text.startsWith('/worktree ')) {
        const [action, name, branch, ...extra] = text.slice('/worktree'.length).trim().split(/\s+/).filter(Boolean);
        if (!action || !name || extra.length || !['create', 'remove'].includes(action) ||
            (action === 'remove' && branch)) {
          say('Uso: /worktree create <nome> [branch] | /worktree remove <nome>');
          continue;
        }
        try {
          const report = action === 'create'
            ? await createWorktree(name, { cwd, ...(branch ? { branch } : {}) })
            : await removeWorktree(name, { cwd });
          say((action === 'create' ? 'Worktree criada: ' : 'Worktree removida: ') + report.path);
        } catch (error) {
          say(chalk.red('Erro: ' + error.message));
        }
        continue;
      }
      if (text === '/agent' || text.startsWith('/agent ')) {
        const args = text.slice('/agent'.length).trim().split(/\s+/).filter(Boolean);
        if (args[0] === 'options') {
          if (args.length !== 1) {
            say('Uso: /agent options');
            continue;
          }
          const report = agentOptionsCommand({ print: false });
          say(pretty ? `  ${chalk.bold('Engines e modelos')}` : 'Engines e modelos:');
          for (const option of report.engines) {
            say(`  ${chalk.cyan(option.id)}  ${option.models.join(' | ')}`);
            say(`    ${chalk.dim(option.discovery)}`);
          }
          say(`  effort  ${report.reasoningEfforts.join(' | ')}`);
          say(chalk.dim('  default usa o modelo ou esforço padrão do engine.'));
          continue;
        }
        if (args[0] === 'config') {
          const [, target, field, value, ...extra] = args;
          if (!target || extra.length || (field && value === undefined) ||
              (field && !['engine', 'model', 'effort'].includes(field))) {
            say('Uso: /agent config <nome> [engine|model|effort] [valor|default]');
            continue;
          }
          try {
            if (!field) {
              const resolved = await manager.resolveAgent(target, { cwd });
              if (!resolved.definition) throw new Error('use um perfil definido em agents/.');
              say(
                `${chalk.cyan(target)} | engine=${resolved.definition.engine}` +
                ` | model=${resolved.definition.model ?? 'default'}` +
                ` | effort=${resolved.definition.reasoningEffort ?? 'default'}`
              );
              say(chalk.dim('Engines: codex, claude, opencode · use /agent options para modelos e esforços.'));
            } else {
              const options = { cwd, print: false };
              if (field === 'engine') {
                options.engine = value;
                options.clearModel = true;
              } else if (field === 'model' && value === 'default') {
                options.clearModel = true;
              } else if (field === 'model') {
                options.model = value;
              } else if (value === 'default') {
                options.clearReasoningEffort = true;
              } else {
                options.reasoningEffort = value;
              }
              const report = await updateAgentCommand(target, options);
              say(
                `${chalk.cyan(target)} | engine=${report.agent.engine}` +
                ` | model=${report.agent.model ?? 'default'}` +
                ` | effort=${report.agent.reasoningEffort ?? 'default'}`
              );
              if (field === 'engine') say(chalk.dim('Modelo redefinido para o padrão do novo engine.'));
            }
          } catch (error) {
            say(chalk.red(`Erro: ${error.message}`));
          }
          continue;
        }
        const name = args.join(' ');
        if (!name) {
          say(current ? `Agente atual: ${chalk.cyan(await describe(current))}` : 'Agente atual: auto.');
          continue;
        }
        if (name === 'auto') {
          current = null;
          auto = true;
          say(pretty
            ? `  ${accent('◆')} ${chalk.bold('auto')}  ${chalk.dim('roteamento automático')}`
            : `Agente: ${chalk.cyan('auto')}`);
          continue;
        }
        try {
          const selected = await describe(name);
          say(pretty
            ? `  ${accent('◆')} ${chalk.bold(selected)}  ${chalk.dim('agente ativo')}`
            : `Agente: ${chalk.cyan(selected)}`);
          current = name;
          auto = false;
        } catch (error) {
          say(chalk.red(`Erro: ${error.message}`));
        }
        continue;
      }
      if (!make && composer && /^\/[a-z][a-z-]*(?:\s|$)/i.test(text) && !text.includes('\n')) {
        say(chalk.yellow('Comando desconhecido. Use Ctrl+P para abrir a paleta.'));
        continue;
      }
      if (view.beginTurn(text, welcomeVisible) && auto) view.composerStatus(undefined, { automatic: true });
      welcomeVisible = false;
      const animated = interactive && process.env.TERM !== 'dumb' &&
        typeof output.cursorTo === 'function' && (output.columns || 0) > 0;
      const spinner = animated
        ? ora({
          text: auto ? 'Escolhendo perfil…' : showThinking ? `Thinking… · ${current}` : `${current} está respondendo…`,
          stream: output, isEnabled: true, color: chalk.level ? 'yellow' : false,
          discardStdin: false, indent: 2,
        }).start()
        : null;
      running = new AbortController();
      let target = current;
      let turnProfile = resolvedProfile;
      let progress = showThinking ? `Thinking… · ${current}` : `${current} está respondendo…`;
      let summaries = 0;
      const onProgress = interactive && showThinking ? (event) => {
        if (running?.signal.aborted) return;
        if (event.type === 'summary' && summaries < 4 && event.text.trim()) {
          summaries++;
          recordActivity(`Resumo do provedor: ${event.text}`);
          spinner?.stop();
          view.thinking(event.text.slice(0, 1500));
          view.composerStatus(turnProfile, { active: target });
          spinner?.start('Preparando resposta…');
        } else if (event.type === 'thinking') {
          recordActivity('Thinking · provedor preparando a resposta');
          if (spinner) spinner.text = 'Thinking…';
        } else if (event.type === 'working') {
          recordActivity('Agente consultando o projeto');
          if (spinner) spinner.text = 'Consultando o projeto…';
        }
      } : undefined;
      try {
        if (auto) {
          const { selected, semantic } = await route(make?.task ?? text, true);
          target = selected.agent;
          turnProfile = selected;
          const reason = selected.reasons.join('; ') || 'padrão';
          const selection = `→ ${target}: ${reason}`;
          const localFallback = ['timeout', 'invalid', 'unavailable'].includes(semantic) ? ' · usando rota local' : '';
          progress = showThinking ? `${selection}${localFallback} · Thinking…` : selection + localFallback;
          if (!spinner) say(selection + localFallback);
        }
        if (pretty) {
          spinner?.stop();
          view.composerStatus(turnProfile, { active: target });
          spinner?.start(progress);
        }
        recordActivity(`${target} · turno iniciado`);
        if (make) await proposalEvent(make.id, 'profile-selected', { agent: target, automatic: auto });
        running.signal.throwIfAborted();
        const prompt = make
          ? `${make.task}\n\nFLUXO /fazer: comece com um plano curto em até três itens; depois entregue um único diff Git aplicável. ` +
            'O Oraculo vai testar o diff numa worktree e pedir aprovação antes de aplicar ao checkout. Não declare aplicação ou testes como já executados.'
          : generatingPatch
          ? 'Transforme a proposta da mensagem anterior em um diff unificado Git completo. ' +
            'Confira o estado atual dos arquivos, entregue um único bloco ```diff``` aplicável e não alegue que houve escrita. ' +
            'Se o contexto anterior não identificar a mudança, diga exatamente o que está faltando.'
          : text;
        const agentOptions = {
          agent: target, cwd, cancelSignal: running.signal,
          knowledgeQuery: make?.task ?? (generatingPatch ? previousTurn?.task : text),
          terminalMarkdown: pretty || generatingPatch || Boolean(make), gitBase: make?.base, chatContext: chatContext(),
        };
        const result = await runAgent({ ...agentOptions, prompt, previousTurn, onProgress });
        spinner?.stop();
        const diff = extractProposal(result.output);
        if (result?.output) {
          view.answer(result.output, target);
          if (previousTurn) {
            const { agent, engine, model } = previousTurn;
            olderTurns.push({ agent, engine, model, ...compactChatTurn(previousTurn, OLDER_TURN) });
            if (olderTurns.length > OLDER_TURN_LIMIT) olderTurns.shift();
          }
          previousTurn = {
            agent: target, engine: result.engine, model: result.model, actualModel: result.actualModel,
            reasoningEffort: result.reasoningEffort, task: make?.task ?? text, answer: result.output,
          };
          if (!make && diff) {
            await releaseProposal();
            pendingPatch = { diff, id: randomUUID() };
            await proposalEvent(pendingPatch.id, 'proposed', { agent: target });
            say('Proposta recebida. Digite “aplique” ou /aplicar para revisar o diff.');
          } else if (generatingPatch && !diff) {
            say('Nenhum diff aplicável foi entregue. Nenhum arquivo foi alterado.');
          }
        }
        usage.record(result);
        if (result?.knowledge?.written?.length) say(chalk.dim('Knowledge: ' + result.knowledge.written.join(', ')));
        if (result?.knowledge?.errors?.length) say(chalk.yellow('Aviso de knowledge: ' + result.knowledge.errors.join('; ')));
        hist.push(make?.task ?? text);
        if (!generatingPatch) {
          recentRequests.push({ task: redact(make?.task ?? text).slice(0, 500), engine: result.engine, model: result.model });
          if (recentRequests.length > 3) recentRequests.shift();
        }
        turns++;
        if (make && !diff) {
          await proposalEvent(make.id, 'rejected', { stage: 'proposal' });
          say('A proposta não contém um diff Git aplicável. Testes não executados.');
        }
        if (make && diff) {
          const maxAttempts = make.retryOnce ? 2 : 1;
          let candidate = diff;
          for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            say('2/3 · Validando o diff e rodando testes em worktree.');
            await proposalEvent(make.id, 'checking', { attempt });
            const { result: tested, review } = await testMake(candidate, make, {
              cwd, cancelSignal: running.signal,
              onCleanupError: (error) => say(chalk.yellow(`Falha ao limpar a worktree de validação: ${terminalText(error.message)}`)),
            });
            const feedback = checkFeedback(tested);
            if (feedback.output) say(terminalText(feedback.output));
            const status = tested.success ? 'Testes passaram na worktree.' : tested.isCanceled
              ? 'Testes cancelados. A proposta não foi aplicada ao checkout.'
              : `Testes falharam (${tested.code === 'COMMAND_FAILED' ? tested.exitCode : tested.code ?? tested.exitCode}). ` +
                'A proposta não foi aplicada ao checkout.';
            await proposalEvent(make.id, tested.success ? 'passed' : tested.isCanceled ? 'canceled' : 'failed', {
              stage: 'checks', attempt, exitCode: tested.exitCode, durationMs: tested.duration, patchHash: review.patchHash,
            });
            lastCheck = {
              proposalId: make.id, status: tested.success ? 'passed' : tested.isCanceled ? 'canceled' : 'failed',
              exitCode: tested.exitCode, base: make.base, files: review.paths,
            };
            previousTurn.answer = `${status}\n${previousTurn.answer}`;
            say(tested.success ? chalk.green(status) : chalk.yellow(status));
            if (tested.success) {
              pendingPatch = {
                id: make.id, diff: candidate, baseline: review,
                tested: { base: make.base, branch: make.branch, timeout: make.timeout },
              };
              await persistProposal(pendingPatch);
              say('3/3 · Proposta testada. Digite /aplicar para revisar antes de confirmar.');
              break;
            }
            if (attempt === maxAttempts || tested.code !== 'COMMAND_FAILED' || running.signal.aborted) break;

            say('Pedindo uma única correção com o resultado do teste.');
            await proposalEvent(make.id, 'retrying', { patchHash: review.patchHash });
            const revised = await runAgent({
              ...agentOptions,
              knowledgeWrite: false,
              prompt: `${prompt}\nUse a falha como evidência para corrigir a proposta. Entregue um diff completo contra a base original.`,
              previous: {
                source: 'workflow.test',
                data: { ...feedback, previousDiff: candidate },
                trust: 'reference-data',
              },
            });
            usage.record(revised);
            const nextDiff = extractProposal(revised.output);
            if (!nextDiff || nextDiff === candidate) {
              await proposalEvent(make.id, 'retry-rejected', { reason: nextDiff ? 'unchanged' : 'missing-diff' });
              say('A correção não trouxe um diff novo. Nenhuma proposta foi aplicada.');
              break;
            }
            view.answer(revised.output, target);
            previousTurn = { ...previousTurn, answer: revised.output };
            candidate = nextDiff;
          }
        }
        if (interactive) {
          await usage.refresh(result.engine, { cancelSignal: running.signal });
          view.footer(usage);
        }
        recordActivity(`${target} · turno concluído`);
      } catch (error) {
        spinner?.stop();
        recordActivity(running.signal.aborted ? 'Turno interrompido' : 'Turno terminou com erro');
        if (make) await proposalEvent(make.id, running.signal.aborted ? 'canceled' : 'failed');
        usage.rememberLimits(turnProfile?.engine, error.quotas);
        if (running.signal.aborted) say(chalk.yellow('Turno cancelado.'));
        else say(chalk.red(`Erro${error.code ? ` (${error.code})` : ''}: ${error.message}`));
      } finally {
        spinner?.stop();
        running = null;
      }
    }
  } finally {
    composer?.suspend();
    rl.close();
    // Persiste o histórico conforme a política do projeto; falha só avisa.
    let persist = true;
    try {
      requireAccess(config?.permissions?.filesystem ?? 'read-write', true, 'filesystem');
    } catch {
      persist = false;
    }
    if (!persist) {
      say(chalk.yellow('Aviso: histórico não persistido (filesystem sem escrita).'));
    } else {
      try {
        await saveHistory(cwd, hist);
      } catch {
        say(chalk.yellow('Aviso: histórico não persistido (falha de escrita).'));
      }
    }
  }
  say(pretty
    ? chalk.dim(`  Sessão encerrada · ${turns} turno(s)`)
    : `Sessão encerrada (${turns} turno(s)).`);
  return { success: true, turns };
}
