import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadConfig } from '../config/loader.js';
import { safePath } from '../knowledge/knowledge-manager.js';
import { assertPermissions } from '../permissions/permission-manager.js';
import { policyError } from '../permissions/policies.js';
import { runGit } from './git-manager.js';

const PATCH_LIMIT = 32 * 1024;
const FILE_LIMIT = 40;
const UNSUPPORTED = /^(?:old mode |new mode |deleted file mode |new file mode (?!100644$)|rename (?:from|to) |copy (?:from|to) |GIT binary patch|Binary files )/m;
const NON_TEXT_MODE = /^index \S+ (?!(?:100644|100755)$)\d{6}$/m;

function patchError(message) {
  return policyError(message, 'PATCH_DENIED');
}

export function extractProposal(text) {
  const patches = [...String(text ?? '').matchAll(/^ {0,3}```(?:diff|patch)[ \t]*\r?\n([\s\S]*?)^ {0,3}```[ \t]*\r?$/gm)]
    .map(([, patch]) => patch.trimStart());
  if (patches.length !== 1 || !patches[0].startsWith('diff --git ')) return null;
  return patches[0].replace(/\r\n/g, '\n');
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}

async function fingerprint(cwd, name, signal) {
  const parts = name.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' ||
      /^(?:\.git|\.oraculo|\.env(?:\..*)?)$/i.test(part) || /[\u0000-\u001f\u007f\\:]/.test(part)) ||
      name.toLowerCase() === 'oraculo.config.json') {
    throw patchError('o diff contém um caminho protegido ou inválido.');
  }
  const path = await safePath(cwd, resolve(cwd, name), { missing: true });
  let file;
  try {
    const before = await lstat(path);
    if (!before.isFile() || before.nlink !== 1) throw patchError(`o destino não é um arquivo regular independente: ${name}`);
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (info.ino !== before.ino || info.dev !== before.dev || info.nlink !== 1) {
      throw patchError(`o destino mudou durante a leitura: ${name}`);
    }
    const hash = createHash('sha256');
    for await (const chunk of file.createReadStream({ autoClose: false, signal })) hash.update(chunk);
    return `${info.mode}:${hash.digest('hex')}`;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  } finally {
    await file?.close();
  }
}

export async function proposalSnapshot(cwd, paths, cancelSignal) {
  const files = [];
  for (const path of paths) {
    cancelSignal?.throwIfAborted();
    files.push([path, await fingerprint(cwd, path, cancelSignal)]);
  }
  return digest(JSON.stringify(files));
}

// Uso interno: a confirmação precisa da revisão exata e não escreve no índice.
export async function applyProposal(patch, {
  cwd = process.cwd(), approval, baseline = approval, worktree, cancelSignal, beforeApply,
} = {}) {
  const config = await loadConfig({ cwd });
  assertPermissions(config, { localWrite: true });
  if (typeof patch !== 'string' || !patch.startsWith('diff --git ') || Buffer.byteLength(patch) > PATCH_LIMIT ||
      /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(patch) ||
      UNSUPPORTED.test(patch) || NON_TEXT_MODE.test(patch)) {
    throw patchError('use um diff de texto Git de até 32 KiB, sem exclusão, renomeação ou mudança de modo.');
  }

  const gitApply = async (flag) => {
    const result = await runGit({
      args: ['apply', '--whitespace=nowarn', ...(flag ? [flag] : []), ...(flag === '--numstat' ? ['-z'] : []), '-'],
      applyWorktree: worktree,
    }, { cwd, timeout: config.runtime.timeout, input: patch, cancelSignal });
    if (!result.success) throw patchError(result.stderr.trim().slice(0, 600) || 'o diff não se aplica ao checkout atual.');
    return result.stdout;
  };
  const stats = await gitApply('--numstat');
  const paths = stats.split('\0').filter(Boolean).map((line) => {
    const match = /^\d+\t\d+\t([^\t]+)$/.exec(line);
    if (!match) throw patchError('o diff precisa conter somente arquivos de texto, sem renomeações.');
    return match[1];
  });
  if (!paths.length || paths.length > FILE_LIMIT || new Set(paths).size !== paths.length) {
    throw patchError('o diff precisa ter de 1 a 40 arquivos de destino distintos.');
  }
  const patchHash = digest(patch);
  const snapshot = await proposalSnapshot(worktree ?? cwd, paths, cancelSignal);
  if (baseline && (baseline.patchHash !== patchHash || baseline.snapshot !== snapshot)) {
    throw patchError('o diff ou os arquivos mudaram desde a revisão. Gere uma nova proposta.');
  }
  if (approval) {
    cancelSignal?.throwIfAborted();
    await beforeApply?.();
    cancelSignal?.throwIfAborted();
  }
  await gitApply(approval ? null : '--check');
  return { paths, patchHash, snapshot };
}
