import { formatTokens, quotaPercent } from './chat-usage.js';
import stringWidth from 'string-width';
import { clipLine, markdownLines, tableLines, terminalLines, terminalText } from './markdown.js';
import { PROVIDERS } from '../commands/connect.js';

const dateFormat = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
});
const timeFormat = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });

function quotaTime(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds >= 8.64e12) return '—';
  return dateFormat.format(new Date(seconds * 1000));
}

function contextSummary(context) {
  if (!context) return 'Janela não informada';
  const left = Math.max(0, context.limit - context.used);
  const steps = Math.min(8, Math.round(context.used / context.limit * 8));
  const meter = '━'.repeat(steps) + '┄'.repeat(8 - steps);
  return `${meter} ${formatTokens(left)} livres de ${formatTokens(context.limit)}`;
}

export function createChatView({ output, chalk, theme, pretty, interactive, say }) {
  const { accent, activity } = theme;
  const width = () => Math.max(1, Math.min(108, (output.columns || 80) - 5));
  const row = (symbol, text) => {
    for (const line of terminalLines(text, width())) say(`  ${symbol} ${line}`);
  };
  const statusGroup = (symbol, fields, { wrap = false } = {}) => {
    const separator = chalk.dim('  ·  ');
    let line = '';
    const print = (text) => {
      if (wrap) row(symbol, text);
      else say(`  ${symbol} ${clipLine(text, width())}`);
    };
    for (const value of fields) {
      const next = line ? line + separator + value : value;
      if (line && stringWidth(next) > width()) {
        print(line);
        line = value;
      } else {
        line = next;
      }
    }
    if (line) print(line);
  };
  const profileFields = (profile, automatic) => {
    const { engine, model, reasoningEffort } = profile ?? {};
    const modelId = terminalText(model).replaceAll('\n', ' ');
    const displayModel = terminalText(profile?.actualModel ?? model).replaceAll('\n', ' ');
    const modelProvider = engine === 'opencode' && modelId.includes('/') ? modelId.split('/', 1)[0] : '';
    const provider = [PROVIDERS[engine]?.label ?? engine, modelProvider].filter(Boolean).join(' / ');
    const empty = automatic ? 'a definir' : 'indisponível';
    const effort = engine === 'codex' ? reasoningEffort ?? 'padrão' : 'não configurável';
    const field = (label, value) => `${chalk.dim(label)} ${chalk.bold(value)}`;
    return [
      field('Modelo', displayModel || (engine ? 'padrão do provedor' : empty)),
      field('Provedor', provider || empty),
      field('Effort', engine ? effort : empty),
    ];
  };
  const clearScreen = () => {
    if (!interactive || process.env.TERM === 'dumb' || typeof output.cursorTo !== 'function' ||
        typeof output.clearScreenDown !== 'function' || !(output.columns > 0)) return false;
    output.cursorTo(0, 0);
    output.clearScreenDown();
    return true;
  };

  return {
    clearScreen,
    profileFields,
    composerStatus(profile, { automatic, proposal, rich, active } = {}) {
      const fields = profileFields(profile, automatic);
      if (active) fields.unshift(chalk.dim(`Respondendo: ${active}`));
      else if (profile && automatic) fields.unshift(chalk.dim(`Último turno: ${profile.agent}`));
      else if (automatic) fields.unshift(chalk.dim(width() >= 32 ? 'Auto · perfil escolhido ao enviar' : 'Perfil automático'));
      else if (!profile) fields.unshift(chalk.dim('Perfil indisponível · /escolher'));
      statusGroup(accent('╭'), [...fields, accent('Só leitura')], { wrap: true });
      if (proposal) {
        const hint = proposal.approval ? 'Aguardando confirmação · /aplicar confirmar'
          : proposal.tested ? 'Diff testado · /aplicar para revisar' : 'Diff pendente · /aplicar para revisar';
        row(activity('◇'), activity(hint));
      }
      if (rich && width() >= 44) {
        statusGroup(chalk.dim('╎'), [chalk.dim('Ctrl+P comandos'), chalk.dim('Alt+P modelos'), chalk.dim('? atalhos')]);
      }
    },
    thinking(summary) {
      const text = terminalText(summary).trim();
      if (!text) return;
      row(activity('◈'), activity.bold('Thinking · resumo do provedor'));
      for (const line of markdownLines(text, width(), chalk)) say(`  ${chalk.dim('┊')} ${line}`);
      say();
    },
    activityLog(entries) {
      say();
      row(activity('◈'), activity.bold('Atividade recente'));
      if (!entries.length) row(chalk.dim('┊'), 'Nenhuma atividade nesta conversa.');
      for (const { time, text } of entries) {
        row(chalk.dim('┊'), `${chalk.dim(timeFormat.format(time))}  ${terminalText(text)}`);
      }
      say();
    },
    shortcuts(rich) {
      say();
      row(accent('⌘'), chalk.bold('Atalhos do chat'));
      for (const [key, description] of rich ? [
        ['Ctrl+P ou /', 'Abrir a paleta de comandos'],
        ['Alt+P', 'Trocar de modelo'],
        ['Ctrl+X, A / M / N', 'Perfis / modelos / nova conversa'],
        ['Ctrl+O', 'Ver atividade recente'],
        ['Alt+T', 'Mostrar ou ocultar Thinking'],
        ['Ctrl+J', 'Adicionar linha ao rascunho'],
        ['Esc', 'Fechar a paleta ou interromper o turno'],
      ] : [
        ['/menu', 'Abrir o menu de atalhos'],
        ['/atividade', 'Ver atividade recente'],
        ['/models', 'Trocar de modelo'],
        ['/thinking', 'Mostrar ou ocultar Thinking'],
        ['Tab / ↑', 'Completar comandos / recuperar mensagens'],
      ]) row(chalk.dim('│'), `${accent(key)}  ${description}`);
      say();
    },
    context({ current, previousTurn, olderTurns, requests, pendingPatch, lastCheck, lastApplied }, window) {
      const model = terminalText(previousTurn?.model).replaceAll('\n', ' ') || 'padrão';
      const compact = pretty && width() < 32;
      const fields = [
        [compact ? 'Perfil' : 'Perfil ativo', current ?? 'auto'],
        [compact ? 'Janela' : 'Janela do último turno', window ? contextSummary(window) : 'não informada'],
        [compact ? 'Turno' : 'Último turno', previousTurn ? `${previousTurn.agent} · ${previousTurn.engine} · ${model}` : 'nenhum'],
        [compact ? 'Histórico' : 'Turnos compactados', String(olderTurns.length)],
        [compact ? 'Pedidos' : 'Pedidos recentes', String(requests.length)],
        ['Proposta', pendingPatch?.approval ? 'aguardando confirmação' : pendingPatch ? 'aguardando revisão' : 'nenhuma'],
        [compact ? 'Teste' : 'Último teste', { passed: 'passou', failed: 'falhou', canceled: 'cancelado' }[lastCheck?.status] ?? 'nenhum'],
        [compact ? 'Aplicados' : 'Arquivos aplicados', String(lastApplied?.length ?? 0)],
      ];
      if (pretty) {
        say();
        row(accent('◇'), chalk.bold(compact ? 'Contexto' : 'Contexto da conversa'));
      } else say('Contexto da conversa');
      for (const [label, value] of fields) {
        if (pretty) row(chalk.dim('│'), `${chalk.bold(label)}: ${value}`);
        else say(`${label}: ${value}`);
      }
      const hint = 'As respostas anteriores só entram no contexto do mesmo perfil, provedor e modelo.';
      if (pretty) {
        if (!compact) row(chalk.dim('╰'), hint);
        say();
      } else say(hint);
    },
    welcome(project, selected, richTerminal) {
      say();
      row(accent('◈'), accent.bold('Oraculo') + chalk.dim('  /  Chat de desenvolvimento'));
      statusGroup(chalk.dim('─'), [
        chalk.dim('Projeto ') + terminalText(project).replaceAll('\n', ' '),
        chalk.dim('Perfil ') + chalk.bold(selected ?? 'auto'),
        accent('Só leitura'),
      ]);
      say();
      row(accent('❯'), 'Descreva uma tarefa ou escolha um comando.');
      statusGroup(chalk.dim('╎'), richTerminal
        ? [accent('/') + ' comandos', accent('/resume') + ' conversas', accent('?') + ' atalhos']
        : [accent('/menu') + ' comandos', accent('/connect') + ' provedores']);
      say();
    },
    beginTurn(text, clearWelcome) {
      if (!interactive) return false;
      if (clearWelcome && clearScreen()) {
        say();
        row(accent('›'), chalk.bold(`Você  ${terminalText(text)}`));
        return true;
      }
      return false;
    },
    answer(text, label, { review = false } = {}) {
      if (!pretty) return say(text);
      say();
      row(review ? activity('◇') : activity('●'), chalk.bold(label));
      for (const line of markdownLines(text, width(), chalk)) say(`  ${chalk.dim('│')} ${line}`);
      say();
    },
    footer(stats) {
      if (!interactive || !stats.last) return;
      const { engine, usage } = stats.last;
      const { input, output, measured, turns } = stats.session;
      const partial = measured < turns ? ` (${measured}/${turns} medidos)` : '';
      const quotas = stats.quotas(engine).filter(({ resetsAt }) => !Number.isFinite(resetsAt) || resetsAt * 1000 > Date.now());
      const quota = quotas.length
        ? `Cota: ${quotaPercent(Math.min(...quotas.map(({ remaining }) => remaining)))} livre no limite mais usado`
        : 'Cota não informada';
      statusGroup(chalk.dim('─'), [
        chalk.dim('Uso'), usage ? `${formatTokens(usage.input + usage.output)} tokens no turno` : 'tokens não informados',
        ...(measured ? [`${formatTokens(input + output)} tokens na sessão${partial}`] : []),
        ...(usage?.context ? [`Contexto: ${contextSummary(usage.context)}`] : []),
        ...(quotas.length ? [quota] : []),
        accent('/uso'),
      ]);
      say();
    },
    usage(stats, engine = stats.last?.engine) {
      const { input, output: generated, measured, turns } = stats.session;
      const last = stats.last?.usage;
      const rows = [
        ['Métrica', 'Valor'],
        ['Último turno', last ? `${formatTokens(last.input)} entrada · ${formatTokens(last.output)} saída` : 'Não informado'],
        ...(last?.cachedInput !== undefined ? [['Entrada em cache', formatTokens(last.cachedInput)]] : []),
        ['Sessão', measured ? `${formatTokens(input + generated)} tokens em ${measured}/${turns} turnos` : 'Nenhum turno medido'],
        ['Contexto do último turno', contextSummary(last?.context)],
      ];
      const quotas = stats.quotas(engine);
      const limitRows = [
        ['Cota da conta', 'Disponível', 'Renova em'],
        ...quotas.map(({ label, remaining, resetsAt }) => [
          terminalText(label).replaceAll('\n', ' '),
          Number.isFinite(resetsAt) && resetsAt * 1000 <= Date.now() ? 'Expirada' : quotaPercent(remaining),
          quotaTime(resetsAt),
        ]),
      ];
      if (pretty) {
        say();
        for (const line of tableLines(rows, width(), chalk)) say(`  ${line}`);
        if (quotas.length) {
          say();
          for (const line of tableLines(limitRows, width(), chalk)) say(`  ${line}`);
        } else row(chalk.dim('─'), 'Cota da conta: não informada pelo provedor.');
        say();
      } else {
        for (const [label, value] of rows.slice(1)) say(`${label}: ${value}`);
        if (!quotas.length) say('Cota da conta: não informada pelo provedor.');
        for (const [label, value, reset] of limitRows.slice(1)) say(`${label}: ${value} · renova em ${reset}`);
      }
    },
  };
}
