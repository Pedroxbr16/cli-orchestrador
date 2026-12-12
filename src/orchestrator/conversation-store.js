import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { knowledgeSettings, safePath } from '../knowledge/knowledge-manager.js';
import { compactChatTurn, LATEST_TURN, OLDER_TURN, OLDER_TURN_LIMIT } from './chat-context.js';

const idSchema = z.uuid();
const engine = z.enum(['codex', 'claude', 'opencode']);
const model = z.string().max(200).nullish();
const turnIdentity = z.object({
  agent: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  engine,
  model,
});
const conversationSchema = z.object({
  turn: turnIdentity.extend({
    actualModel: model,
    reasoningEffort: z.enum(['low', 'medium', 'high', 'xhigh']).nullish(),
    task: z.string().min(1).max(LATEST_TURN.task),
    answer: z.string().min(1).max(LATEST_TURN.answer),
  }).strict(),
  olderTurns: z.array(turnIdentity.extend({
    task: z.string().min(1).max(OLDER_TURN.task),
    answer: z.string().min(1).max(OLDER_TURN.answer),
  }).strict()).max(OLDER_TURN_LIMIT).default([]),
  requests: z.array(z.object({
    engine,
    model,
    task: z.string().max(500),
  }).strict()).max(3),
}).strict();

async function conversationDir(cwd, write = false) {
  await knowledgeSettings(cwd, write);
  return safePath(cwd, join(cwd, '.oraculo', 'conversations'), { missing: true });
}

export async function saveConversation(turn, { cwd, requests, olderTurns }) {
  const dir = await conversationDir(cwd, true);
  const data = conversationSchema.parse({
    turn: {
      agent: turn.agent, engine: turn.engine, model: turn.model,
      actualModel: typeof turn.actualModel === 'string' ? turn.actualModel.slice(0, 200) : undefined,
      reasoningEffort: turn.reasoningEffort,
      ...compactChatTurn(turn, LATEST_TURN),
    },
    olderTurns,
    requests: requests.map(({ engine, model, task }) => ({ engine, model, task })),
  });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await safePath(cwd, dir);
  const id = randomUUID();
  const temporary = join(dir, `${id}.tmp`);
  await writeFile(temporary, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
  try {
    await link(temporary, join(dir, `${id}.json`));
  } finally {
    await unlink(temporary).catch(() => {});
  }
  return id;
}

export async function listConversations({ cwd }) {
  const dir = await conversationDir(cwd);
  const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const conversations = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const id = entry.name.slice(0, -5);
    if (!idSchema.safeParse(id).success) continue;
    const stat = await lstat(join(dir, entry.name)).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stat?.isFile()) conversations.push({ id, time: stat.mtimeMs });
  }
  return conversations.sort((a, b) => b.time - a.time || a.id.localeCompare(b.id));
}

export async function readConversation(id, { cwd }) {
  if (!idSchema.safeParse(id).success) throw new Error('Informe o ID completo ou use /resume para escolher.');
  const dir = await conversationDir(cwd);
  try {
    const file = await safePath(cwd, join(dir, `${id}.json`));
    const stat = await lstat(file);
    if (stat.isFile() && stat.size <= 96 * 1024) {
      const data = await readFile(file, 'utf8');
      try {
        return conversationSchema.parse(JSON.parse(data));
      } catch {
        // O conteúdo inválido não deve aparecer na mensagem do terminal.
      }
    }
    throw new Error('Arquivo de conversa inválido.');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Conversa não encontrada neste projeto.');
    throw error;
  }
}
