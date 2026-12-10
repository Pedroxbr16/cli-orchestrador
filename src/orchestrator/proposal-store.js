import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { knowledgeSettings, safePath } from '../knowledge/knowledge-manager.js';

const uuid = z.uuid();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const recordSchema = z.object({
  id: uuid,
  diff: z.string().refine((diff) => Buffer.byteLength(diff) <= 32 * 1024),
  baseline: z.object({
    paths: z.array(z.string().min(1)).min(1).max(40),
    patchHash: hash,
    snapshot: hash,
  }).strict(),
  tested: z.object({
    base: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    branch: z.string().min(1),
    timeout: z.number().int().min(1).max(2147483647),
  }).strict().optional(),
}).strict();

async function proposalDir(cwd, write = false) {
  const config = await knowledgeSettings(cwd, write);
  if (!config.chat?.persistProposals) {
    throw new Error('Para retomar propostas, habilite chat.persistProposals no oraculo.config.json.');
  }
  return safePath(cwd, join(cwd, '.oraculo', 'proposals'), { missing: true });
}

function proposalPath(dir, id) {
  if (!uuid.safeParse(id).success) throw new Error('Informe o ID completo da proposta.');
  return join(dir, `${id}.json`);
}

export async function saveProposal({ id, diff, baseline, tested }, { cwd }) {
  const data = recordSchema.parse({ id, diff, baseline, tested });
  const dir = await proposalDir(cwd, true);
  const file = await safePath(cwd, proposalPath(dir, id), { missing: true });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await safePath(cwd, dir);
  const temporary = join(dir, `${randomUUID()}.tmp`);
  await writeFile(temporary, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
  try {
    await link(temporary, file);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export async function listProposals({ cwd }) {
  const dir = await proposalDir(cwd);
  const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  return entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map(({ name }) => name.slice(0, -5)).filter((id) => uuid.safeParse(id).success).sort();
}

export async function readProposal(id, { cwd }) {
  const dir = await proposalDir(cwd);
  try {
    const file = await safePath(cwd, proposalPath(dir, id));
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > 256 * 1024) throw new Error('Arquivo de proposta inválido.');
    const data = recordSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    if (data.id !== id) throw new Error('O ID não corresponde ao arquivo da proposta.');
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Proposta indisponível: pode já ter sido aplicada ou descartada.');
    throw error;
  }
}

// Consumo único: duas sessões podem revisar o mesmo diff, mas só uma remove
// o registro. Mesmo se a aplicação for interrompida, o diff não reaparece.
export async function consumeProposal(id, { cwd }) {
  const dir = await proposalDir(cwd, true);
  try {
    const file = await safePath(cwd, proposalPath(dir, id));
    await unlink(file);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Proposta indisponível: pode já ter sido aplicada ou descartada.');
    throw error;
  }
}
