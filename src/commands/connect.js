import { homedir } from 'node:os';
import { execa } from 'execa';
import { openCodeEndpoint, openCodeHeaders } from '../agents/opencode-connection.js';

export const PROVIDERS = {
  codex: { label: 'OpenAI · Codex', login: ['login'], status: ['login', 'status'] },
  claude: { label: 'Anthropic · Claude Code', login: ['auth', 'login'], status: ['auth', 'status'] },
  opencode: { label: 'OpenCode V2', login: ['auth', 'login'] },
};

async function openCodeStatus(signal) {
  const base = openCodeEndpoint();
  if (!base) return 'Configure ORACULO_OPENCODE_URL';
  const response = await fetch(new URL('/api/model', base), {
    redirect: 'error', headers: openCodeHeaders(), signal,
  });
  await response.body?.cancel();
  if (response.ok) return response.headers.get('content-type')?.includes('application/json')
    ? 'Servidor acessível · contas gerenciadas pelo OpenCode'
    : 'Servidor não retornou o formato da API V2';
  if ([401, 403].includes(response.status)) return 'Servidor recusou a autenticação';
  return `API de modelos indisponível (HTTP ${response.status})`;
}

export async function providerStatuses(cancelSignal) {
  return Promise.all(Object.entries(PROVIDERS).map(async ([id, provider]) => {
    const deadline = AbortSignal.timeout(4000);
    const signal = cancelSignal ? AbortSignal.any([cancelSignal, deadline]) : deadline;
    let status;
    try {
      if (id === 'opencode') {
        status = await openCodeStatus(signal);
      } else {
        const result = await execa(id, provider.status, {
          cwd: homedir(), stdin: 'ignore', cancelSignal: signal,
          reject: false, maxBuffer: 64 * 1024, forceKillAfterDelay: 500,
        });
        status = result.code === 'ENOENT' ? 'CLI não instalado'
          : result.exitCode === 0 ? 'Login confirmado pelo CLI'
            : 'Login não confirmado';
      }
    } catch {
      status = id === 'opencode' ? 'Não foi possível verificar o servidor V2' : 'Não foi possível consultar o login';
    }
    return { id, ...provider, status };
  }));
}

export function providerLogin(id) {
  if (!Object.hasOwn(PROVIDERS, id)) return null;
  const { label, login } = PROVIDERS[id];
  if (id !== 'opencode') return { label, args: login };

  const endpoint = openCodeEndpoint();
  if (!endpoint) {
    return { label, hint: 'Configure ORACULO_OPENCODE_URL para o servidor V2 e abra /connect novamente.' };
  }
  if (process.env.ORACULO_OPENCODE_TOKEN) {
    return { label, hint: 'Com um gateway Bearer, conecte as contas diretamente no OpenCode desse servidor.' };
  }
  const password = process.env.ORACULO_OPENCODE_PASSWORD ?? process.env.OPENCODE_PASSWORD;
  return {
    label, args: ['--server', endpoint.origin, ...login],
    env: password ? { OPENCODE_PASSWORD: password } : undefined,
  };
}

export function launchProviderLogin(id, { args, env }, cancelSignal) {
  return execa(id, args, { cwd: homedir(), stdio: 'inherit', env, reject: false, cancelSignal });
}
