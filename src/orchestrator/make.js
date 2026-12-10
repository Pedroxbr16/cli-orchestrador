import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { delimiter, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { loadConfig } from '../config/loader.js';
import { applyProposal, proposalSnapshot } from '../git/apply-proposal.js';
import { runGit } from '../git/git-manager.js';
import { createWorktree, removeWorktree, removeWorktreeBranch } from '../git/worktree.js';
import { redact } from '../memory/memory-manager.js';
import { assertPermissions } from '../permissions/permission-manager.js';
import { runProcess } from '../shell/process.js';

export async function checkMakeBase({ cwd, timeout, expected, cancelSignal }) {
  const status = await runGit({
    args: ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=no', '--ignore-submodules=none', '--no-renames'],
  }, { cwd, timeout, cancelSignal });
  cancelSignal?.throwIfAborted();
  if (!status.success) throw new Error('Não foi possível verificar a base Git de /fazer.');
  const entries = status.stdout.split('\0').filter(Boolean);
  const base = entries.find((entry) => entry.startsWith('# branch.oid '))?.slice('# branch.oid '.length);
  const branch = entries.find((entry) => entry.startsWith('# branch.head '))?.slice('# branch.head '.length);
  if (!base || base === '(initial)' || !branch) throw new Error('/fazer precisa de um repositório com pelo menos um commit.');
  const dirty = entries.some((entry) => !entry.startsWith('# '));
  if (expected && (base !== expected.base || branch !== expected.branch || dirty)) {
    throw new Error('O checkout mudou desde o teste. Gere e teste uma nova proposta com /fazer.');
  }
  if (dirty) {
    throw new Error('/fazer precisa de uma base sem mudanças em arquivos rastreados. Use /aplicar para revisar uma proposta no checkout atual.');
  }
  return { base, branch, timeout };
}

export async function prepareMake({ cwd }) {
  const config = await loadConfig({ cwd });
  assertPermissions(config, { localWrite: true });
  const argv = config.workflow?.test;
  if (!argv) {
    throw new Error('Configure workflow.test em oraculo.config.json com um comando de teste confiável, por exemplo ["npm", "test"].');
  }
  const [command, ...args] = argv;
  const directories = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  for (const dir of directories) {
    const path = resolve(cwd, dir, command);
    try {
      if (!(await stat(path)).isFile()) continue;
      await access(path, constants.X_OK);
    } catch {
      // Assim como na resolução de PATH, passa para o próximo candidato.
      continue;
    }
    const base = await checkMakeBase({ cwd, timeout: config.runtime.timeout });
    return { command: path, args, argv, ...base, id: randomUUID(), retryOnce: config.workflow.retryOnce };
  }
  throw new Error(`O executável de teste "${command}" não foi encontrado no PATH.`);
}

export async function testMake(patch, make, { cwd, cancelSignal, onCleanupError = () => {} }) {
  const { command, args, timeout } = make;
  await checkMakeBase({ cwd, timeout, expected: make, cancelSignal });
  const review = await applyProposal(patch, { cwd, cancelSignal });
  const name = `make-${make.id.replaceAll('-', '')}`;
  const created = await createWorktree(name, { cwd, base: make.base });
  const worktree = resolve(cwd, created.path);
  try {
    await applyProposal(patch, { cwd, worktree, approval: review, cancelSignal });
    const candidate = await proposalSnapshot(worktree, review.paths, cancelSignal);
    const result = await runProcess(command, args, {
      cwd: worktree, timeout, cancelSignal, cleanupGroup: true,
      env: { ...process.env, PAGER: 'cat', GIT_EDITOR: 'false', GIT_TERMINAL_PROMPT: '0' },
    });
    if (!result.success) return { result, review };
    if (candidate !== await proposalSnapshot(worktree, review.paths, cancelSignal)) {
      throw new Error('O comando de teste modificou arquivos da proposta. Rode um check que não os altere.');
    }
    await checkMakeBase({ cwd, timeout, expected: make, cancelSignal });
    if (review.snapshot !== await proposalSnapshot(cwd, review.paths, cancelSignal)) {
      throw new Error('Os arquivos do checkout mudaram durante o teste. Gere uma nova proposta com /fazer.');
    }
    return { result, review };
  } finally {
    try {
      await removeWorktree(name, { cwd, force: true });
      await removeWorktreeBranch(created.branch, { cwd, timeout });
    } catch (error) {
      onCleanupError(error);
    }
  }
}

export function checkFeedback({ exitCode, code, stdout, stderr }) {
  const text = redact(stripVTControlCharacters([stdout, stderr].filter(Boolean).join('\n'))).trim();
  return {
    exitCode, code,
    output: text.length > 4500 ? `${text.slice(0, 2250)}\n… saída omitida …\n${text.slice(-2250)}` : text,
  };
}
