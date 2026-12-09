import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { execa } from 'execa';
import { codexEnv } from './codex.js';
import { jsonLines } from '../usage.js';

async function codexQuery(method, signal, params) {
  const input = new PassThrough();
  const child = execa('codex', ['app-server', '--listen', 'stdio://'], {
    cwd: homedir(), input, env: codexEnv(), extendEnv: false, cancelSignal: signal,
    shell: false, reject: false, forceKillAfterDelay: 500, maxBuffer: 1024 * 1024,
  });
  const lines = createInterface({ input: child.stdout });
  const send = (message) => input.write(`${JSON.stringify(message)}\n`);
  let result;
  lines.on('line', (line) => {
    const [event] = jsonLines(line);
    if (event?.id === 0) {
      if (event.error) {
        input.end();
        return;
      }
      send({ method: 'initialized' });
      send({ id: 1, method, params });
    }
    if (event?.id === 1) {
      result = event.result;
      input.end();
    }
  });
  send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'oraculo', version: '0.1' } } });
  try {
    await child;
  } finally {
    lines.close();
    input.destroy();
  }
  return result;
}

export async function codexModels(signal) {
  const result = await codexQuery('model/list', signal, { limit: 100, includeHidden: false });
  return (Array.isArray(result?.data) ? result.data : [])
    .map(({ model, displayName }) => ({ id: model, label: displayName }));
}

export async function codexQuotas(signal) {
  const snapshot = (await codexQuery('account/rateLimits/read', signal))?.rateLimits;
  return [snapshot?.primary, snapshot?.secondary].flatMap((window, index) => {
    if (!Number.isFinite(window?.usedPercent)) return [];
    const minutes = window.windowDurationMins;
    const duration = minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`;
    return [{
      label: minutes > 0 ? `Codex · ${duration}` : `Codex · janela ${index + 1}`,
      remaining: 100 - window.usedPercent,
      resetsAt: window.resetsAt,
    }];
  });
}
