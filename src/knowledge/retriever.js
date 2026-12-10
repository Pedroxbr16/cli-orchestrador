import { knowledgeError } from './knowledge-manager.js';

function normalize(text) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

const commonWords = new Set((
  'a ao aos as com como da das de do dos e em entre essa esse esta este eu isso me meu minha na nas no nos o os ' +
  'ou para pela pelas pelo pelos por qual quais quando que se sem ser sobre um uma voce pode poderia preciso quero ' +
  'diga dizer explique explicar mostre mostrar ' +
  'an and are can could do does for from how in is it me of on or please should show tell that the this to what when with would you'
).split(' '));

function words(text) {
  return normalize(text).match(/[\p{L}\p{N}_-]*[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? [];
}

export function searchDocuments(documents, query, { limit = 5, maxChars = 6000, task = false } = {}) {
  if (typeof query !== 'string' || query.length > 4096) throw knowledgeError('Consulta deve ser texto com até 4096 caracteres.');
  const unique = [...new Set(words(query))];
  const terms = task ? unique.filter((term) => !commonWords.has(term)).slice(0, 24) : unique;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw knowledgeError('Limit deve ser um inteiro entre 1 e 20.');
  if (!task && !terms.length) throw knowledgeError('Informe ao menos uma palavra para buscar.');
  if (!terms.length) return [];
  const results = [];
  for (const doc of documents) {
    const lines = doc.text.split('\n');
    // Bounded windows preserve original line numbers, including very long lines.
    const windows = [];
    let text = '';
    let lineNumber = 1;
    for (let i = 0; i < lines.length; i++) {
      if (text && (text.length + lines[i].length + 1 > 1200 || i + 1 - lineNumber >= 10)) {
        windows.push({ text, line: lineNumber });
        text = '';
      }
      if (lines[i].length > 1200) {
        for (let offset = 0; offset < lines[i].length; offset += 1100) {
          windows.push({ text: lines[i].slice(offset, offset + 1200), line: i + 1 });
        }
        continue;
      }
      if (!text) lineNumber = i + 1;
      text += (text ? '\n' : '') + lines[i];
    }
    if (text) windows.push({ text, line: lineNumber });
    for (const window of windows) {
      const normalized = normalize(window.text);
      const exact = new Set(words(window.text));
      let score = 0;
      for (const term of terms) {
        if (exact.has(term)) score += 2;
        else if (term.length >= 5 && normalized.includes(term)) score++;
      }
      if (score) results.push({
        id: doc.id, title: doc.title, ...window, score,
        source: { path: `knowledge/${doc.id}`, line: window.line },
      });
    }
  }
  results.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id) || a.line - b.line);
  const selected = [];
  let chars = 0;
  for (const result of results) {
    if (selected.length >= limit) break;
    if (chars + result.text.length > maxChars) break;
    selected.push(result);
    chars += result.text.length;
  }
  return selected;
}
