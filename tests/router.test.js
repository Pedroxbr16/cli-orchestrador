import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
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
