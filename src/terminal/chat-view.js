import { formatTokens, quotaPercent } from './chat-usage.js';
import { markdownLines, tableLines, terminalLines, terminalText } from './markdown.js';
import { PROVIDERS } from '../commands/connect.js';

const dateFormat = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
});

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

export function createChatView({ output, chalk, pretty, interactive, say }) {
  const accent = chalk.cyan;
  const width = () => Math.max(10, (output.columns || 80) - 5);
  const row = (symbol, text) => {
    for (const line of terminalLines(text, width())) say(`  ${symbol} ${line}`);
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
    composerStatus(profile, { automatic }) {
      if (!profile) {
        row(accent('╭'), chalk.dim(automatic
          ? 'Auto · modelo, provedor e esforço definidos ao enviar'
          : 'Perfil indisponível · /escolher para trocar'));
        return;
      }
      const { engine, model, reasoningEffort } = profile;
      const modelId = terminalText(model).replaceAll('\n', ' ');
      const displayModel = terminalText(profile.actualModel ?? model).replaceAll('\n', ' ');
      const modelProvider = engine === 'opencode' && modelId.includes('/') ? modelId.split('/', 1)[0] : '';
      const provider = [PROVIDERS[engine]?.label ?? engine, modelProvider].filter(Boolean).join(' / ');
      const effort = engine === 'codex' ? reasoningEffort ?? 'padrão' : 'não configurável';
      const field = (label, value) => `${chalk.dim(label)} ${chalk.bold(value)}`;
      const fields = [
        field('Modelo', displayModel || 'padrão do provedor'),
        field('Provedor', provider),
        field('Esforço', effort),
      ];
      if (automatic) fields.unshift(chalk.dim(`Último turno: ${profile.agent}`));
      row(accent('╭'), fields.join(chalk.dim('  ·  ')));
    },
    thinking(summary) {
      const text = terminalText(summary).trim();
      if (!text) return;
      row(chalk.dim('╭'), chalk.bold('Thinking · resumo do provedor'));
      for (const line of markdownLines(text, width(), chalk)) say(`  ${chalk.dim('│')} ${line}`);
      say();
    },
    welcome(project, selected, needsSetup, richTerminal) {
      const wide = width() >= 39;
      say();
      if (wide) {
        say(accent('  █▀█ █▀▄ ▄▀█ █▀▀ █ █ █   █▀█'));
        say(accent('  █▄█ █▀▄ █▀█ █▄▄ █▄█ █▄▄ █▄█'));
      } else {
        say(accent.bold('  ORACULO'));
      }
      say();
      row(accent('◆'), `${chalk.bold('Agentes para o seu projeto')}  ${chalk.dim(terminalText(project).slice(0, 64))}`);
      row(accent('◆'), `${chalk.bold(selected ?? 'auto')}  ${chalk.dim(selected ? 'agente ativo' : 'escolhe o agente para cada tarefa')}`);
      say();
      row(accent('›'), needsSetup ? 'Digite /iniciar para instalar os perfis.' : 'Digite sua tarefa e pressione Enter.');
      row(chalk.dim('/'), `${accent('/connect')} provedores  ${accent('/escolher')} perfis  ${accent('/uso')} tokens e cota`);
      if (richTerminal) {
        row(chalk.dim('⌨'), 'Ctrl+P comandos  ·  Ctrl+J nova linha  ·  Esc interrompe');
        row(chalk.dim('⌨'), 'Ctrl+X, A perfis  ·  Ctrl+X, M modelos  ·  Ctrl+X, N nova conversa');
      } else if (wide && interactive) row(chalk.dim('⌨'), 'Tab completa comandos  ·  ↑ recupera mensagens');
      say();
    },
    beginTurn(text, clearWelcome) {
      if (!interactive) return;
      if (clearWelcome && clearScreen()) {
        say();
        row(accent('›'), chalk.bold(`Você  ${terminalText(text)}`));
      }
    },
    answer(text, label) {
      if (!pretty) return say(text);
      say();
      row(accent('◆'), chalk.bold(label));
      for (const line of markdownLines(text, width(), chalk)) say(`  ${chalk.dim('│')} ${line}`);
      say();
    },
    footer(stats) {
      if (!interactive || !stats.last) return;
      const { engine, model, usage } = stats.last;
      const { input, output, measured, turns } = stats.session;
      row(accent('─'), `${engine}${model ? ` · ${terminalText(model)}` : ''} · ${
        usage ? `${formatTokens(usage.input + usage.output)} tokens no turno` : 'tokens não informados'}`);
      if (measured) {
        const partial = measured < turns ? ` (${measured}/${turns} turnos medidos)` : '';
        row(chalk.dim('─'), `${formatTokens(input + output)} tokens na sessão${partial}`);
      }
      if (usage?.context) row(chalk.dim('─'), `Contexto: ${contextSummary(usage.context)}`);
      const quotas = stats.quotas(engine).filter(({ resetsAt }) => !Number.isFinite(resetsAt) || resetsAt * 1000 > Date.now());
      const quota = quotas.length
        ? `Cota: ${quotaPercent(Math.min(...quotas.map(({ remaining }) => remaining)))} livre no limite mais usado`
        : 'Cota não informada';
      row(chalk.dim('─'), `${quota}  ·  ${accent('/uso')} detalhes`);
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
