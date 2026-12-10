import { inheritedSkills, listAgents } from '../agents/agent-loader.js';
import { knowledgeSettings } from '../knowledge/knowledge-manager.js';
import { AgentManager } from '../agents/agent-manager.js';
import { buildAgentContext } from '../agents/agent-context.js';
import { assertAgentContextExecution } from '../permissions/permission-manager.js';
import { appendAudit } from '../logger/audit.js';
import { classifyIntent } from './route-intent.js';

const normalize = (value) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const intents = {
  architect: ['arquitet', 'architecture', 'planej', 'planning', 'design'],
  developer: ['implement', 'corrig', 'fix', 'desenvolv', 'build', 'endpoint'],
  reviewer: ['revis', 'review', 'regress'],
  security: ['segur', 'security', 'autentic', 'auth', 'oauth', 'ldap', 'vulnerab'],
};
const specialties = {
  frontend: ['frontend', 'front end', 'interface', 'ui', 'ux', 'css', 'html', 'react', 'vue', 'svelte',
    'layout', 'componente visual', 'acessibilidade', 'responsividade', 'design system', 'dashboard', 'landing page'],
  backend: ['backend', 'back end', 'api', 'apis', 'endpoint', 'endpoints', 'banco de dados', 'database', 'sql', 'orm',
    'migration', 'migracao', 'fila', 'queue', 'webhook', 'graphql', 'contrato da api'],
  infra: ['infra', 'infraestrutura', 'infrastructure', 'devops', 'deploy', 'rollback', 'docker', 'dockerfile',
    'kubernetes', 'terraform', 'ansible', 'ci cd', 'github actions', 'gitlab ci', 'observabilidade', 'provisionamento'],
};

const terms = (value) => normalize(value).match(/[\p{L}\p{N}]+/gu) ?? [];

export async function routeTask(task, { cwd = process.cwd(), skills = [], executableOnly = false, semantic = false, cancelSignal } = {}) {
  if (typeof task !== 'string' || !task.trim() || task.length > 4096) throw new Error('Tarefa deve ter de 1 a 4096 caracteres.');
  if (!Array.isArray(skills) || skills.length > 20 || skills.some((skill) => typeof skill !== 'string' || !skill.trim() || skill.length > 100)) {
    throw new Error('Informe até 20 skills não vazias.');
  }
  const config = await knowledgeSettings(cwd);
  const classify = semantic && Boolean(config.routing?.semantic);
  const entries = await listAgents({ cwd });
  const registered = new Map(entries.filter(({ agent }) => agent).map(({ name, agent }) => [name, agent]));
  const words = terms(task);
  const sentence = ` ${words.join(' ')} `;
  const mentions = (phrase) => sentence.includes(` ${phrase} `);
  const required = [...new Set(skills.map(normalize))];
  const candidates = [];
  const ignored = entries.filter((entry) => entry.error).map(({ name, error }) => ({ name, error }));
  const manager = executableOnly || classify ? new AgentManager() : null;
  const catalog = new Map();
  for (const { agent } of entries) {
    if (!agent) continue;
    const profiles = (agent.useSkillsFrom ?? []).map((name) => registered.get(name));
    if (profiles.some((profile) => !profile || profile.name === agent.name)) {
      ignored.push({ name: agent.name, error: 'Perfil de skill herdada ausente, inválido ou autorreferente.' });
      continue;
    }
    const available = inheritedSkills(agent, profiles).map(normalize);
    if (!required.every((skill) => available.includes(skill))) continue;
    if (manager) {
      try {
        const { permissions } = buildAgentContext(agent, task, config);
        assertAgentContextExecution(manager.getAgent(agent.engine).name, permissions);
      } catch (error) {
        if (error.code !== 'AGENT_POLICY_UNSUPPORTED') throw error;
        ignored.push({ name: agent.name, error: error.message });
        continue;
      }
    }
    if (classify) catalog.set(agent.name, {
      name: agent.name, role: agent.role, description: agent.description.slice(0, 280),
      skills: available.slice(0, 12), ...agent.routing,
    });
    const reasons = [];
    let score = required.length * 10;
    if (required.length) reasons.push('skills solicitadas: ' + required.join(', '));
    const mentioned = available.filter((skill) => {
      const phrase = terms(skill).join(' ');
      return phrase && mentions(phrase);
    });
    score += mentioned.length * 5;
    if (mentioned.length) reasons.push('skills mencionadas: ' + mentioned.join(', '));
    const role = normalize(agent.role);
    const specialist = Object.hasOwn(specialties, role);
    const matched = specialist
      ? specialties[role].filter(mentions)
      : Object.hasOwn(intents, role)
        ? intents[role].filter((term) => words.some((word) => word.startsWith(term)))
        : [];
    score += matched.length * (specialist ? 7 : 3);
    if (matched.length) reasons.push('intenção compatível com ' + agent.role + ': ' + matched.join(', '));
    candidates.push({
      agent: agent.name,
      engine: agent.engine,
      model: agent.model ?? null,
      reasoningEffort: agent.reasoningEffort ?? null,
      role: agent.role,
      score,
      reasons,
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.agent.localeCompare(b.agent));
  if (!candidates.length && required.length) throw new Error('Nenhum agent válido possui todas as skills solicitadas.');
  const [first, second] = candidates;
  const configured = candidates.find((candidate) => candidate.agent === config.agents.default);
  const general = candidates.find((candidate) => normalize(candidate.role) === 'developer');
  const fallback = configured ?? general ?? first;
  if (!fallback) {
    if (manager && entries.some(({ agent }) => agent)) {
      throw new Error('Nenhum perfil pode executar com a política atual. Confira /agents ou instale os perfis de leitura com /iniciar.');
    }
    throw new Error('Nenhum agent personalizado válido está disponível. Defina um perfil em agents/.');
  }
  const report = { selected: first, candidates, fallback: first.score === 0, ignored };
  if (report.fallback) {
    report.selected = {
      ...fallback,
      reasons: [configured
        ? 'sem correspondência; usando agents.default'
        : general ? 'sem correspondência; usando perfil geral' : 'sem correspondência; usando primeiro perfil disponível'],
    };
  }
  if (!semantic) return report;
  if (!classify) return { ...report, semantic: 'disabled' };
  if (!second || (first.score > required.length * 10 && first.score - second.score >= 3)) {
    return { ...report, semantic: 'clear' };
  }
  if (candidates.length > 12) return { ...report, semantic: 'candidate-limit' };
  const intent = await classifyIntent(task, candidates.map(({ agent }) => catalog.get(agent)), { cwd, config, cancelSignal });
  const selected = candidates.find(({ agent }) => agent === intent.agent);
  await appendAudit({
    workflow: 'routing', event: intent.status, agent: selected?.agent ?? report.selected.agent,
    localAgent: report.selected.agent, candidateCount: candidates.length,
  }, { cwd }).catch(() => {});
  if (!selected) return { ...report, semantic: intent.status };
  return {
    ...report, fallback: false, semantic: intent.status,
    selected: { ...selected, reasons: ['intenção classificada entre perfis elegíveis', ...selected.reasons] },
  };
}
