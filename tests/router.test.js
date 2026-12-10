import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgent } from '../src/agents/agent-loader.js';
import { routeTask } from '../src/orchestrator/router.js';
import { askCommand } from '../src/commands/ask.js';
import { initCommand } from '../src/commands/init.js';
import { prepareAgentRun } from '../src/agents/agent-runner.js';

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'oraculo-router-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await createAgent('backend', { cwd, role: 'developer' });
  await createAgent('security', { cwd, role: 'security' });
  await writeFile(join(cwd, 'agents/security/agent.yaml'), 'name: security\ndescription: teste\nengine: codex\nrole: security\nskills: [ldap, oauth]\n');
  return cwd;
}
test('router usa skills e intenção com motivo verificável', async (t) => {
  const cwd = await fixture(t);
  const report = await routeTask('Corrigir autenticação LDAP', { cwd });
  assert.equal(report.selected.agent, 'security');
  assert.ok(report.selected.reasons.length);
  assert.equal((await routeTask('implementar endpoint', { cwd })).selected.agent, 'backend');
  assert.equal((await routeTask('tarefa', { cwd, skills: ['oauth'] })).selected.agent, 'security');
  await assert.rejects(routeTask('tarefa', { cwd, skills: ['missing'] }), /Nenhum agent/);
});
test('fallback e profiles inválidos não geram escolha silenciosa incorreta', async (t) => {
  const cwd = await fixture(t);
  assert.equal((await routeTask('olá', { cwd })).selected.agent, 'backend');
  assert.equal((await routeTask('olá', { cwd })).fallback, true);
  await writeFile(join(cwd, 'agents/security/agent.yaml'), '{');
  const report = await routeTask('LDAP', { cwd });
  assert.equal(report.ignored[0].name, 'security');
  await assert.rejects(askCommand({ prompt: 'implementar endpoint', auto: true, cwd }), { code: 'AGENT_POLICY_UNSUPPORTED' });
  await assert.rejects(askCommand({ agent: 'backend', prompt: 'teste', auto: true, cwd }), /sem agent explícito/);
});

test('init instala os especialistas e o router reconhece tarefas de cada área', async (t) => {
  const cwd = await fixture(t);
  const config = join(cwd, 'agents/backend/agent.yaml');
  const custom = 'name: backend\ndescription: perfil existente\nengine: codex\nrole: backend\n';
  await writeFile(config, custom);
  const dry = await initCommand({ cwd, specialists: true, dryRun: true });
  assert.ok(dry.existing.includes('agents/backend/agent.yaml'));
  assert.ok(dry.created.includes('knowledge/global/especialidades/frontend.md'));

  await initCommand({ cwd, specialists: true });
  const repeat = await initCommand({ cwd, specialists: true });
  assert.deepEqual(repeat.created, []);
  assert.equal(await readFile(config, 'utf8'), custom);
  assert.equal((await routeTask('Refinar layout do front-end', { cwd })).selected.agent, 'frontend');
  assert.equal((await routeTask('Implementar endpoint para relatórios', { cwd })).selected.agent, 'backend');
  assert.equal((await routeTask('Ajustar CI/CD e rollback', { cwd })).selected.agent, 'infra');
  assert.equal((await routeTask('Pesquisar capitais', { cwd })).fallback, true);

  const { context } = await prepareAgentRun({ agent: 'frontend', prompt: 'Acessibilidade da interface', cwd });
  assert.match(context.instructions, /gradiente com moderação/);
  assert.ok(context.knowledge.snippets.some(({ id, text }) =>
    id === 'global/especialidades/frontend.md' && text.includes('https://www.w3.org/')));
});

test('linha de base do roteamento automático com os perfis distribuídos', async (t) => {
  const cwd = join(import.meta.dirname, '..');
  const cases = [
    ['frontend', 'O layout fica espremido quando abro o painel no celular.'],
    ['frontend', 'O foco some ao navegar pela interface usando Tab.'],
    ['frontend', 'O CSS do botão está sobrescrevendo os estilos do modal.'],
    ['backend', 'O webhook entrega o mesmo evento duas vezes.'],
    ['backend', 'Clientes antigos ainda precisam do campo anterior no contrato da API.'],
    ['backend', 'Precisamos reprocessar as mensagens que ficaram presas na fila.'],
    ['infra', 'O rollback falha quando a versão anterior não está no registro.'],
    ['infra', 'Os jobs no GitHub Actions não estão compartilhando o cache.'],
    ['infra', 'O Terraform quer recriar um recurso em toda execução.'],
    ['security', 'A autenticação deixa a sessão ativa depois do logout.'],
    ['security', 'Quais os riscos de aceitar tokens OAuth de múltiplos emissores?'],
    ['architect', 'Desenhe a arquitetura de um serviço com dois consumidores independentes.'],
    ['reviewer', 'Revise este diff e aponte possíveis regressões.'],
    ['developer', 'Corrija o cálculo de arredondamento em valores negativos.', true],
    ['developer', 'Implemente o arredondamento em valores negativos.'],
    ['developer', 'Olá, por onde começo?', true],
  ];
  for (const [expected, task, fallback = false] of cases) {
    await t.test(task, async () => {
      const report = await routeTask(task, { cwd, executableOnly: true });
      assert.equal(report.selected.agent, expected);
      assert.equal(report.fallback, fallback);
      assert.ok(report.selected.reasons.length);
    });
  }
});

test('roteamento semântico só consulta o modelo em casos ambíguos e valida perfis elegíveis', async (t) => {
  const cwd = await fixture(t);
  await writeFile(join(cwd, 'oraculo.config.json'), JSON.stringify({
    agents: { default: 'backend' },
    routing: { semantic: { model: 'teste/rapido', timeoutMs: 1000 } },
  }));
  await writeFile(join(cwd, 'agents/backend/agent.yaml'),
    'name: backend\ndescription: integrações\nengine: codex\nrole: developer\nskills: [integracoes]\n' +
    'permissions: { filesystem: read-only, gitLocal: read-only }\n');
  await writeFile(join(cwd, 'agents/security/agent.yaml'),
    'name: security\ndescription: autorização\nengine: codex\nrole: security\nskills: [oauth]\n' +
    'permissions: { filesystem: read-only, gitLocal: read-only }\n' +
    'routing: { when: acesso indevido, avoid: revisão visual, examples: ["Perdi acesso, mas ainda consigo entrar."] }\n');
  await createAgent('bloqueado', { cwd, engine: 'codex', role: 'reviewer' });
  await writeFile(join(cwd, 'agents/backend/prompt.md'), 'Instrução privada: nunca incluir no catálogo.');

  const requests = [];
  let response = '{"agent":"security"}';
  const server = createServer(async (request, reply) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({ path: request.url, body: JSON.parse(body) });
    if (response === undefined) {
      reply.writeHead(503).end();
      return;
    }
    reply.writeHead(200, { 'Content-Type': 'application/json' });
    reply.end(JSON.stringify({ data: { text: response } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const saved = process.env.ORACULO_OPENCODE_URL;
  process.env.ORACULO_OPENCODE_URL = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    if (saved === undefined) delete process.env.ORACULO_OPENCODE_URL;
    else process.env.ORACULO_OPENCODE_URL = saved;
  });

  const task = 'Perdi acesso, mas ainda consigo entrar.';
  assert.equal((await routeTask(task, { cwd })).selected.agent, 'backend');
  assert.equal((await routeTask('autenticação OAuth', { cwd, semantic: true })).semantic, 'clear');
  assert.equal((await routeTask(task, { cwd, semantic: true, skills: ['oauth'] })).selected.agent, 'security');
  assert.equal(requests.length, 0);

  const report = await routeTask(task, { cwd, semantic: true });
  assert.equal(report.selected.agent, 'security');
  assert.equal(report.semantic, 'selected');
  assert.match(report.selected.reasons[0], /perfis elegíveis/);
  assert.equal(requests[0].path, '/api/experimental/generate/text');
  assert.deepEqual(requests[0].body.model, { providerID: 'teste', id: 'rapido' });
  assert.match(requests[0].body.prompt, /acesso indevido/);
  assert.doesNotMatch(requests[0].body.prompt, /bloqueado|Instrução privada/);

  for (const [answer, status] of [
    ['{"agent":"bloqueado"}', 'invalid'],
    ['{"agent":"security","ignore":true}', 'invalid'],
    ['{"agent":null}', 'abstained'],
    [undefined, 'unavailable'],
  ]) {
    response = answer;
    const fallback = await routeTask(task, { cwd, semantic: true });
    assert.equal(fallback.semantic, status);
    assert.equal(fallback.selected.agent, 'backend');
  }
  assert.equal(requests.length, 5);
  const audit = await readFile(join(cwd, '.oraculo/logs/agents.jsonl'), 'utf8');
  assert.match(audit, /"workflow":"routing","event":"selected","agent":"security","localAgent":"backend"/);
  assert.doesNotMatch(audit, /Perdi acesso|Instrução privada/);
});
