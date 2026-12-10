import stringWidth from 'string-width';
import { clipLine, terminalLines, terminalText } from './markdown.js';

const fold = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function createPalette({ output, chalk, theme, select, dismiss }) {
  const { accent, focus } = theme;
  let dialog;

  function matches() {
    const terms = fold(dialog.query).trim().split(/\s+/).filter(Boolean);
    const found = dialog.items.filter(({ command, label }) =>
      terms.every((term) => fold(`${command} ${label}`).includes(term)));
    const exact = found.findIndex(({ command }) => fold(command.trim()) === `/${fold(dialog.query.trim()).replace(/^\//, '')}`);
    return exact > 0 ? [found[exact], ...found.slice(0, exact), ...found.slice(exact + 1)] : found;
  }

  function render() {
    if (!dialog) return;
    const columns = output.columns || 80;
    const rows = output.rows || 24;
    const width = Math.max(2, Math.min(74, columns - 4));
    const maxItems = Math.max(1, Math.min(10, rows - 6));
    const left = ' '.repeat(Math.max(0, Math.floor((columns - width) / 2)));
    const items = matches();
    const start = Math.max(0, Math.min(dialog.index - maxItems + 1, items.length - maxItems));
    const row = (text, focused = false) => {
      const clipped = clipLine(text, width - 2);
      const cell = ` ${clipped}${' '.repeat(Math.max(0, width - 1 - stringWidth(clipped)))}`;
      return `${left}${chalk.dim('│')}${focused ? focus(cell) : cell}${chalk.dim('│')}`;
    };
    const queryLabel = dialog.slash ? '/' : '';
    const query = terminalLines(queryLabel + dialog.query, width - 8).at(-1);
    const count = items.length ? `${dialog.index + 1}/${items.length}` : '0 resultados';
    const border = (a, b) => left + chalk.dim(a + '─'.repeat(width) + b);
    const options = items.slice(start, start + maxItems);
    const contentWidth = width - 2;
    const title = accent.bold(dialog.title);
    const titleGap = contentWidth - stringWidth(title) - stringWidth(count);
    const header = titleGap > 1 ? title + ' '.repeat(titleGap) + chalk.dim(count) : title;
    const content = [
      border('╭', '╮'),
      row(header),
      row(`${accent('›')} ${query || chalk.dim('Filtrar…')}${accent('▏')}`),
      border('├', '┤'),
      ...options.map(({ command, label, showCommand }, offset) => {
        const focused = start + offset === dialog.index;
        const text = showCommand ? `${focused ? command.trim() : accent(command.trim())}  ${label}` : label;
        return row(`${focused ? '›' : ' '} ${text}`, focused);
      }),
      ...(!items.length ? [row(chalk.dim('Nenhuma opção correspondente'))] : []),
      row(chalk.dim(width >= 49 ? '↑↓ navegar   Enter escolher   Tab inserir   Esc voltar' : '↑↓ · Enter · Esc')),
      border('╰', '╯'),
    ];
    output.cursorTo(0, 0);
    output.clearScreenDown();
    if (columns < 12 || rows < 8) {
      const selected = items[dialog.index];
      output.write(clipLine(selected?.command.trim() ?? dialog.title, Math.max(1, columns - 1)));
      return;
    }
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
      } else if (key.name === 'home' || key.name === 'end') {
        dialog.index = key.name === 'home' ? 0 : Math.max(0, items.length - 1);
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
