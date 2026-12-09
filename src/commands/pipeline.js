import { randomUUID } from 'node:crypto';
import { preparePipeline } from '../orchestrator/pipeline.js';
import { executeSequence } from '../orchestrator/runner.js';
import { assertAgentContextExecution } from '../permissions/permission-manager.js';
import { saveSession } from '../orchestrator/session.js';
import { AgentManager } from '../agents/agent-manager.js';
import { executeAgentRun } from '../agents/agent-runner.js';

export async function pipelineCommand(task, { cwd = process.cwd(), file, dryRun = false, cancelSignal } = {}) {
  const plan = await preparePipeline(task, { cwd, file });
  const steps = plan.steps.map(({ agent, context, engineName, input, output }) => {
    let blocked;
    try {
      assertAgentContextExecution(engineName, context.permissions);
    } catch (error) {
      if (error.code !== 'AGENT_POLICY_UNSUPPORTED') throw error;
      if (!dryRun) throw error;
      blocked = error.message;
    }
    return { agent, engine: context.engine, input, output, permissions: context.permissions, blocked };
  });
  if (dryRun) {
    console.log(JSON.stringify({
      name: plan.name,
      execution: steps.some((step) => step.blocked) ? 'blocked-until-secure-engine' : 'read-only',
      steps,
    }, null, 2));
    return { success: true, plan };
  }
  const session = { id: randomUUID(), name: plan.name, startedAt: new Date().toISOString(), status: 'running', steps: [] };
  await saveSession(session, { cwd, create: true });
  const manager = new AgentManager();
  const result = await executeSequence(plan, {
    cancelSignal,
    execute: ({ context }, { cancelSignal }) => executeAgentRun(
      { adapter: manager.getAgent(context.engine), context }, { cwd, cancelSignal },
    ),
    onStep: async (steps) => { session.steps = steps; await saveSession(session, { cwd }); },
  });
  session.status = result.status;
  session.steps = result.steps;
  await saveSession(session, { cwd });
  console.log(JSON.stringify({ id: session.id, ...result }, null, 2));
  return { success: result.status === 'completed', status: result.status };
}
