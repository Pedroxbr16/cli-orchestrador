import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import { loadConfig } from '../config/loader.js';
import { assertPermissions } from '../permissions/permission-manager.js';
import { runProcess } from '../shell/process.js';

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
      return { command: path, args, argv, timeout: config.runtime.timeout };
    } catch {
      // Assim como na resolução de PATH, passa para o próximo candidato.
    }
  }
  throw new Error(`O executável de teste "${command}" não foi encontrado no PATH.`);
}

export function testMake({ command, args, timeout }, { cwd, cancelSignal }) {
  return runProcess(command, args, { cwd, timeout, cancelSignal });
}
