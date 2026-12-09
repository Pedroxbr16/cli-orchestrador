export function* jsonLines(text) {
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event && typeof event === 'object') yield event;
    } catch {
      // Alguns CLIs escrevem mensagens de inicialização fora do JSON.
    }
  }
}

export const isTokenCount = (value) => Number.isSafeInteger(value) && value >= 0;

export function tokenUsage(input, output, cachedInput) {
  if (!isTokenCount(input) || !isTokenCount(output)) return undefined;
  return { input, output, ...(isTokenCount(cachedInput) ? { cachedInput } : {}) };
}
