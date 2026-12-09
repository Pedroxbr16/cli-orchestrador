import stringWidth from 'string-width';
import { terminalLines, terminalText } from './markdown.js';

const fold = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function createPalette({ output, chalk, select, dismiss }) {
  let dialog;

  function matches() {
    const terms = fold(dialog.query).trim().split(/\s+/).filter(Boolean);
    const found = dialog.items.filter(({ command, label }) =>
      terms.every((term) => fold(`${command} ${label}`).includes(term)));
    const exact = found.findIndex(({ command }) => fold(command.trim()) === `/${fold(dialog.query.trim())}`);
    return exact > 0 ? [found[exact], ...found.slice(0, exact), ...found.slice(exact + 1)] : found;
  }

  function render() {
    if (!dialog) return;
    const columns = output.columns || 80;
    const rows = output.rows || 24;
    const width = Math.max(12, Math.min(68, columns - 4));
    const maxItems = Math.max(1, Math.min(9, rows - 7));
    const left = ' '.repeat(Math.max(0, Math.floor((columns - width) / 2)));
    const items = matches();
    const start = Math.max(0, Math.min(dialog.index - maxItems + 1, items.length - maxItems));
    const clip = (text) => {
      const lines = terminalLines(text, width - 2);
      return lines.length > 1 ? `${terminalLines(text, width - 3)[0]}…` : lines[0];
    };
    const row = (text) => {
      const clipped = clip(text);
      return `${left}│ ${clipped}${' '.repeat(Math.max(0, width - 1 - stringWidth(clipped)))}│`;
    };
    const queryLabel = dialog.slash ? '/' : '';
    const query = terminalLines(queryLabel + dialog.query, width - 8).at(-1);
    const content = [
      `${left}┌${'─'.repeat(width)}┐`,
      row(chalk.bold.cyan(dialog.title)),
      row(`${chalk.cyan('›')} ${query || chalk.dim('Buscar…')}${chalk.cyan('▏')}`),
      `${left}├${'─'.repeat(width)}┤`,
      ...items.slice(start, start + maxItems).map(({ command, label, showCommand }, offset) => {
        const focused = start + offset === dialog.index;
        const text = showCommand ? `${command}  ${label}` : label;
        return row(focused ? chalk.bold.cyan(`› ${text}`) : `  ${text}`);
      }),
      ...(!items.length ? [row(chalk.dim('Nenhuma opção correspondente'))] : []),
      row(chalk.dim('↑ ↓  navegar   Enter  escolher   Esc  voltar')),
      `${left}└${'─'.repeat(width)}┘`,
    ];
    output.cursorTo(0, 0);
    output.clearScreenDown();
    output.cursorTo(0, Math.max(0, Math.floor((rows - content.length) / 3)));
    output.write(content.join('\n'));
  }

  function close() {
    if (!dialog) return;
    dialog = undefined;
    output.off('resize', render);
    output.write('\x1b[?1049l\x1b[?25h');
  }

  return {
    get open() { return dialog !== undefined; },
    show(title, items, { slash = false } = {}) {
      if (!dialog) {
        output.write('\x1b[?1049h\x1b[?25l');
        output.on('resize', render);
      }
      dialog = {
        title: terminalText(title), slash, query: '', index: 0,
        items: items.map((item) => ({ ...item, label: terminalText(item.label).replaceAll('\n', ' ') })),
      };
      render();
    },
    close,
    key(text, key) {
      const items = matches();
      if (key.name === 'escape' || (key.ctrl && ['c', 'd'].includes(key.name))) {
        close();
        dismiss();
        return;
      }
      if (key.name === 'return' || key.name === 'enter' || key.name === 'tab') {
        const typed = `/${dialog.query.trimStart()}`;
        const match = items[dialog.index];
        const explicit = dialog.slash && typed.length > 1 && !items.length;
        const chosen = explicit ? { command: typed } : match;
        if (!chosen) return;
        close();
        select(chosen.command, chosen.insert || key.name === 'tab');
        return;
      }
      if (key.name === 'up' || key.name === 'down' || (key.ctrl && ['p', 'n'].includes(key.name))) {
        const delta = ['up', 'p'].includes(key.name) ? -1 : 1;
        if (items.length) dialog.index = (dialog.index + delta + items.length) % items.length;
      } else if (key.name === 'backspace' || (key.ctrl && key.name === 'u') ||
                 (text && !key.ctrl && !key.meta)) {
        dialog.query = key.name === 'backspace' ? [...dialog.query].slice(0, -1).join('')
          : key.ctrl ? '' : (dialog.query + terminalText(text)).slice(0, 512);
        dialog.index = 0;
      } else {
        return;
      }
      render();
    },
  };
}
