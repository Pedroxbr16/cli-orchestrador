import { policyError, requireAccess } from './policies.js';
import { openCodeEndpoint } from '../agents/opencode-connection.js';

export function assertPermissions(config, operation) {
  const permissions = config.permissions;
  requireAccess(permissions.filesystem, operation.localWrite, 'filesystem');
  requireAccess(permissions.gitLocal, operation.localWrite, 'Git local');
  if (operation.remote) {
    requireAccess(permissions.gitRemote, operation.remoteWrite, 'Git remoto');
  }
}

export function assertAgentExecution(engine, { write = false } = {}) {
  const readOnlyEngines = ['Codex', 'Claude Code', 'OpenCode'];
  let reason = 'integração segura ainda indisponível.';
  if (readOnlyEngines.includes(engine)) {
    if (write) reason = 'escrita ainda indisponível: use perfil read-only (filesystem e Git local).';
    else if (engine !== 'OpenCode' || openCodeEndpoint()) return;
    else reason = 'configure ORACULO_OPENCODE_URL para geração via API do OpenCode V2.';
  }
  throw policyError(`${engine}: ${reason}`, 'AGENT_POLICY_UNSUPPORTED');
}

export function assertAgentContextExecution(engine, permissions) {
  const write = permissions.filesystem === 'read-write' || permissions.gitLocal === 'read-write';
  assertAgentExecution(engine, { write });
  if ((engine === 'Codex' || engine === 'Claude Code') &&
      (permissions.filesystem !== 'read-only' || permissions.gitLocal !== 'read-only')) {
    throw policyError(`${engine}: o CLI exige filesystem e Git local em read-only.`, 'AGENT_POLICY_UNSUPPORTED');
  }
}
