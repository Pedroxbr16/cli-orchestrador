import { stripVTControlCharacters } from 'node:util';
import { marked } from 'marked';
import stringWidth from 'string-width';
import wrapAnsi from 'wrap-ansi';

export function terminalText(text) {
  return stripVTControlCharacters(String(text ?? ''))
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .replaceAll('\t', '    ');
}

export function terminalLines(text, width, { trim = true } = {}) {
  return wrapAnsi(text, Math.max(1, width), { hard: true, trim }).split('\n');
}

export function clipLine(text, width) {
  if (stringWidth(text) <= width) return text;
  if (width <= 1) return width === 1 ? '…' : '';
  return `${terminalLines(text, width - 1, { trim: false })[0]}…`;
}

function inline(tokens, colors) {
  return tokens.map((token) => {
    const text = token.tokens ? inline(token.tokens, colors) : (token.text ?? token.raw);
    switch (token.type) {
      case 'strong': return colors.bold(text);
      case 'em': return colors.italic(text);
      case 'del': return colors.strikethrough(text);
      case 'codespan': return colors.cyan(text);
      case 'link':
      case 'image': return token.href === text ? text : `${text} (${token.href})`;
      case 'br': return '\n';
      default: return text;
    }
  }).join('');
}

export function tableLines(rows, width, colors, align = []) {
  const columns = rows[0].length;
  const borderWidth = columns * 3 + 1;
  const available = width - borderWidth;
  if (available < columns * 8) {
    // Em terminais estreitos ainda mostramos os nomes das colunas por registro.
    return rows.slice(1).flatMap((row, index) => [
      ...(index ? [''] : []),
      ...row.flatMap((value, column) => terminalLines(`${colors.bold(rows[0][column])}: ${value}`, width)),
    ]);
  }
  const widths = rows[0].map((_, index) => Math.max(1,
    ...rows.flatMap((row) => row[index].split('\n').map((line) => stringWidth(line)))));
  let total = widths.reduce((sum, size) => sum + size, 0);
  while (total > available) {
    const widest = widths.indexOf(Math.max(...widths));
    widths[widest]--;
    total--;
  }
  const divider = (left, middle, right) =>
    colors.dim(left + widths.map((size) => '─'.repeat(size + 2)).join(middle) + right);
  const edge = colors.dim('│');
  const lines = [divider('┌', '┬', '┐')];
  rows.forEach((row, rowIndex) => {
    const cells = row.map((value, column) => terminalLines(value, widths[column]));
    for (let line = 0; line < Math.max(...cells.map((cell) => cell.length)); line++) {
      const contents = cells.map((cell, column) => {
        const text = cell[line] ?? '';
        const padding = Math.max(0, widths[column] - stringWidth(text));
        const left = align[column] === 'right' ? padding : align[column] === 'center' ? Math.floor(padding / 2) : 0;
        return ` ${' '.repeat(left)}${rowIndex === 0 ? colors.bold(text) : text}${' '.repeat(padding - left)} `;
      });
      lines.push(edge + contents.join(edge) + edge);
    }
    if (rowIndex === 0 && rows.length > 1) lines.push(divider('├', '┼', '┤'));
  });
  lines.push(divider('└', '┴', '┘'));
  return lines;
}

function renderBlocks(tokens, width, colors) {
  return tokens.flatMap((token) => {
    switch (token.type) {
      case 'space': return [''];
      case 'heading': return terminalLines(colors.bold.cyan(inline(token.tokens, colors)), width);
      case 'code': {
        const language = token.lang?.split(/\s+/, 1)[0];
        const code = token.text.split('\n').map((line) => {
          if (language !== 'diff') return line;
          if (/^(?:diff --git |--- |\+\+\+ )/.test(line)) return colors.bold(line);
          if (line.startsWith('@@')) return colors.cyan(line);
          if (line.startsWith('+')) return colors.green(line);
          if (line.startsWith('-')) return colors.red(line);
          return line;
        }).join('\n');
        return [
          ...terminalLines(colors.dim(`┌ ${language === 'diff' ? 'diff · alterações' : language || 'código'}`), width),
          ...terminalLines(code, width - 2, { trim: false }).map((line) => `${colors.dim('│')} ${line}`),
          colors.dim('└'),
        ];
      }
      case 'table':
        return tableLines([token.header, ...token.rows].map((row) =>
          row.map((cell) => inline(cell.tokens, colors))), width, colors, token.align);
      case 'list':
        return token.items.flatMap((item, index) => {
          const bullet = item.task ? (item.checked ? '✓' : '□') : token.ordered ? `${token.start + index}.` : '•';
          const indent = stringWidth(bullet) + 1;
          if (width <= indent + 2) return terminalLines(item.raw.trimEnd(), width);
          return renderBlocks(item.tokens.filter(({ type }) => type !== 'checkbox'), width - indent, colors)
            .map((line, lineIndex) => `${lineIndex === 0 ? colors.cyan(bullet) + ' ' : ' '.repeat(indent)}${line}`);
        });
      case 'blockquote':
        return renderBlocks(token.tokens, Math.max(4, width - 2), colors).map((line) => `${colors.dim('▏')} ${line}`);
      case 'hr': return [colors.dim('─'.repeat(width))];
      default:
        return terminalLines(token.tokens ? inline(token.tokens, colors) : token.raw.trimEnd(), width);
    }
  });
}

export function markdownLines(text, width, colors) {
  const safe = terminalText(text).trimEnd();
  try {
    return renderBlocks(marked.lexer(safe), width, colors);
  } catch {
    return terminalLines(safe, width);
  }
}
