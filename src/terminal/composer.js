import readline from 'node:readline';
import { createPalette } from './palette.js';
import { terminalText } from './markdown.js';

export function createComposer({ input, output, lineInput, rl, chalk, theme, actions, interrupt, busy, historyLimit }) {
  const originalRaw = Boolean(input.isRaw);
  let enabled = false;
  let accepting = false;
  let prompt = '';
  let beforePrompt;
  let profileFields = [];
  let draft = [];
  let held;
  let submitted;
  let nextDraft = '';
  let paste;
  let leaderUntil = 0;
  const continuation = `  ${chalk.dim('…')} `;
  const palette = createPalette({ output, chalk, theme, select: choose, dismiss: drawPrompt, status: () => profileFields });
  const onEnd = () => lineInput.end();

  function replaceLine(text) {
    rl.write(null, { ctrl: true, name: 'a' });
    rl.write(null, { ctrl: true, name: 'k' });
    if (text) rl.write(text);
  }

  function send() {
    accepting = false;
    rl.write(undefined, { name: 'return' });
  }

  function choose(command, insert) {
    if (insert) {
      accepting = true;
      replaceLine(command);
      return;
    }
    if (rl.line || draft.length) held = { line: rl.line, cursor: rl.cursor, draft };
    draft = [];
    rl.setPrompt(prompt);
    replaceLine(command);
    send();
  }

  function addDraftLine() {
    const line = rl.line;
    replaceLine('');
    output.write(line + '\n');
    draft.push(line);
    rl.setPrompt(continuation);
    rl.prompt(true);
  }

  function insertPaste(text) {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    if (palette.open) {
      palette.key(lines.join(' '), {});
      return;
    }
    if (lines.length === 1) {
      rl.write(lines[0]);
      return;
    }
    const suffix = rl.line.slice(rl.cursor);
    replaceLine(rl.line.slice(0, rl.cursor) + lines.shift());
    for (const line of lines) {
      addDraftLine();
      rl.write(line);
    }
    const cursor = rl.cursor;
    rl.write(suffix);
    rl.cursor = cursor;
    rl.prompt(true);
  }

  function drawPrompt() {
    if (!palette.open) {
      accepting = true;
      if (held) {
        draft = held.draft;
        rl.line = held.line;
        rl.cursor = held.cursor;
        held = undefined;
      }
    }
    rl.setPrompt(draft.length ? continuation : prompt);
    if (!palette.open) {
      beforePrompt?.();
      beforePrompt = undefined;
      rl.prompt(true);
      if (nextDraft) {
        const buffered = nextDraft;
        nextDraft = '';
        insertPaste(buffered);
      }
    }
  }

  function keypress(text, key = {}) {
    if (key.name === 'paste-start') {
      paste = '';
      return;
    }
    if (paste !== undefined) {
      if (key.name === 'paste-end') {
        if (palette.open || (accepting && !busy())) insertPaste(paste);
        else nextDraft += paste;
        paste = undefined;
      } else {
        if (['enter', 'return'].includes(key.name)) paste += key.name === 'enter' ? '\n' : '\r';
        else if (key.name === 'tab') paste += '\t';
        else if (text && !key.ctrl && !key.meta) paste += terminalText(text);
      }
      return;
    }
    if (palette.open) {
      palette.key(text, key);
      return;
    }
    if (busy() || !accepting) {
      if (key.name === 'escape' || (key.ctrl && key.name === 'c')) interrupt();
      else if (key.name === 'backspace') nextDraft = [...nextDraft].slice(0, -1).join('');
      else if (key.ctrl && key.name === 'u') nextDraft = '';
      else if (text === '\n') nextDraft += '\n';
      else if (text && !key.ctrl && !key.meta && !['return', 'enter', 'tab'].includes(key.name)) {
        nextDraft += terminalText(text);
      }
      return;
    }
    if (key.ctrl && key.name === 'p') {
      palette.show('Comandos', actions);
      return;
    }
    if ((key.meta && key.name === 'p') || (key.meta && key.name === 't') || (key.ctrl && key.name === 'o')) {
      choose(key.ctrl ? '/atividade' : key.name === 'p' ? '/models' : '/thinking');
      return;
    }
    if (text === '?' && !key.meta && !key.ctrl && !rl.line && !draft.length) {
      choose('/atalhos');
      return;
    }
    if (text === '/' && !key.meta && !key.ctrl && !rl.line && !draft.length) {
      palette.show('Comandos', actions, { slash: true });
      return;
    }
    if (key.ctrl && key.name === 'x') {
      leaderUntil = Date.now() + 1500;
      return;
    }
    if (Date.now() <= leaderUntil) {
      leaderUntil = 0;
      if (['a', 'm', 'n'].includes(key.name) && !key.ctrl && !key.meta) {
        choose({ a: '/escolher', m: '/models', n: '/new' }[key.name]);
        return;
      }
    }
    if (text === '\n' || (key.ctrl && key.name === 'j') ||
        (['return', 'enter'].includes(key.name) && (key.shift || key.meta))) {
      addDraftLine();
      return;
    }
    if (key.name === 'return' || key.name === 'enter') {
      if (draft.length) {
        submitted = { text: [...draft, rl.line].join('\n'), previous: rl.history[0] };
        draft = [];
      }
      send();
      return;
    }
    if (key.ctrl && key.name === 'c' && draft.length) {
      draft = [];
      rl.setPrompt(prompt);
    }
    lineInput.emit('keypress', text, key);
  }

  return {
    activate() {
      if (enabled) return;
      enabled = true;
      readline.emitKeypressEvents(input, rl);
      input.on('keypress', keypress);
      input.once('end', onEnd);
      input.setRawMode(true);
      output.write('\x1b[?2004h');
      input.resume();
    },
    suspend() {
      if (!enabled) return;
      palette.close();
      enabled = false;
      input.off('keypress', keypress);
      input.off('end', onEnd);
      input.pause();
      input.setRawMode(originalRaw);
      output.write('\x1b[?2004l');
    },
    prompt(nextPrompt, renderStatus, fields) {
      prompt = nextPrompt;
      beforePrompt = renderStatus;
      profileFields = fields;
      drawPrompt();
    },
    take(line) {
      if (submitted === undefined) return line;
      const { text, previous } = submitted;
      submitted = undefined;
      if (line && rl.history[0] === line && previous !== line) rl.history.shift();
      if (rl.history[0] !== text) rl.history.unshift(text);
      rl.history.splice(historyLimit);
      return text;
    },
    menu(title, items) {
      palette.show(title, items.map(([command, label]) => ({ command, label })));
    },
  };
}
