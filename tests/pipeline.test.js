import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, access, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createAgent } from '../src/agents/agent-loader.js';
import { preparePipeline, pipelineSchema } from '../src/orchestrator/pipeline.js';
import { executeSequence } from '../src/orchestrator/runner.js';
import { pipelineCommand } from '../src/commands/pipeline.js';
import { saveSession, readSession, listSessions } from '../src/orchestrator/session.js';

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'oraculo-pipeline-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const name of ['architect', 'developer', 'reviewer']) await createAgent(name, { cwd });
  return cwd;
}
test('pipeline valida dependências e outputs duplicados', () => {
  assert.equal(pipelineSchema.safeParse({ name: 'x', steps: [{ agent: 'a', input: 'later', output: 'plan' }] }).success, false);
  assert.equal(pipelineSchema.safeParse({ name: 'x', steps: [
    { agent: 'a', output: 'same' }, { agent: 'b', output: 'same' },
  ] }).success, false);
});

test('sequência passa resultados estruturados e interrompe falhas', async (t) => {
  const cwd = await fixture(t);
  const plan = await preparePipeline('tarefa', { cwd });
  const seen = [];
  const completed = await executeSequence(plan, {
    execute: async (step) => {
      seen.push(step.context.previous);
      return { success: true, output: { stage: step.output } };
    },
  });
  assert.equal(completed.status, 'completed');
  assert.equal(seen[1].data.stage, 'plan');
  assert.equal(seen[1].trust, 'reference-data');
  let calls = 0;
  const failed = await executeSequence(plan, { execute: async () => {
    calls++;
    return { success: false };
  } });
  assert.equal(failed.status, 'failed');
  assert.equal(calls, 1);
  const canceled = await executeSequence(plan, { execute: async () => { throw new Error('não deve chamar'); },
    cancelSignal: AbortSignal.abort() });
  assert.equal(canceled.status, 'canceled');
});

test('pipeline bloqueado não cria sessão nem executa agents', async (t) => {
  const cwd = await fixture(t);
  await assert.rejects(pipelineCommand('teste', { cwd }), { code: 'AGENT_POLICY_UNSUPPORTED' });
  await assert.rejects(access(join(cwd, '.oraculo')), { code: 'ENOENT' });
  await writeFile(join(cwd, 'bad.yaml'), 'name: x\nsteps: []');
  await assert.rejects(preparePipeline('teste', { cwd, file: 'bad.yaml' }));
});

test('pipeline usa a API de texto OpenCode e repassa a saída sem persistir o conteúdo', async (t) => {
  const cwd = await fixture(t);
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({
      method: request.method, path: request.url, authorization: request.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks)),
    });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: { text: requests.length === 1 ? 'plano simulado' : 'revisão simulada' } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  for (const [key, value] of Object.entries({
    ORACULO_OPENCODE_URL: `http://127.0.0.1:${server.address().port}`,
    ORACULO_OPENCODE_PASSWORD: 'senha de teste',
    ORACULO_OPENCODE_TOKEN: '',
  })) {
    const saved = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    });
  }
  for (const name of ['architect', 'reviewer']) {
    await writeFile(join(cwd, 'agents', name, 'agent.yaml'),
      `name: ${name}\ndescription: teste\nengine: opencode\nmodel: teste/modelo\n` +
      'permissions:\n  filesystem: read-only\n  gitLocal: read-only\n  gitRemote: disabled\n');
  }
  const file = 'leitura.yaml';
  await writeFile(join(cwd, file),
    'name: leitura\nsteps:\n  - agent: architect\n    output: plano\n' +
    '  - agent: reviewer\n    input: plano\n    output: revisao\n');
  const result = await pipelineCommand('tarefa de teste', { cwd, file });
  assert.equal(result.success, true);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].path, '/api/experimental/generate/text');
  assert.equal(requests[0].authorization, `Basic ${Buffer.from('opencode:senha de teste').toString('base64')}`);
  assert.deepEqual(Object.keys(requests[0].body).sort(), ['model', 'prompt']);
  assert.deepEqual(requests[0].body.model, { providerID: 'teste', id: 'modelo' });
  assert.match(requests[1].body.prompt, /SAÍDA DA ETAPA ANTERIOR.*\n.*plano simulado/);
  const [session] = await listSessions({ cwd });
  assert.equal(session.status, 'completed');
  assert.deepEqual(session.steps.map((step) => step.status), ['completed', 'completed']);
  const persisted = await readFile(join(cwd, '.oraculo', 'sessions', `${session.id}.json`), 'utf8');
  assert.doesNotMatch(persisted, /plano simulado|revisão simulada|tarefa de teste/);
  const audit = await readFile(join(cwd, '.oraculo', 'logs', 'agents.jsonl'), 'utf8');
  assert.doesNotMatch(audit, /plano simulado|revisão simulada|tarefa de teste/);
  await assert.rejects(pipelineCommand('tarefa de teste', { cwd }), { code: 'AGENT_POLICY_UNSUPPORTED' });
  assert.equal(requests.length, 2);
});

test('sessões persistem somente metadados e validam IDs e atualização', async (t) => {
  const cwd = await fixture(t);
  const session = { id: randomUUID(), name: 'test', startedAt: new Date().toISOString(), status: 'running', steps: [] };
  await saveSession(session, { cwd, create: true });
  session.status = 'completed';
  await saveSession(session, { cwd });
  assert.equal((await readSession(session.id, { cwd })).status, 'completed');
  assert.equal((await listSessions({ cwd })).length, 1);
  await assert.rejects(readSession('../escape', { cwd }));
  await assert.rejects(saveSession({ ...session, prompt: 'secret' }, { cwd }));
});
