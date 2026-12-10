import { z } from 'zod';
import { defaults } from './defaults.js';

const accessLevel = z.enum(['disabled', 'read-only', 'read-write']);

export const configSchema = z.object({
  project: z.object({ name: z.string().trim().min(1) }).strict().optional(),
  agents: z.object({
    default: z.string().trim().min(1).default(defaults.agents.default),
  }).strict().prefault({}),
  permissions: z.object({
    filesystem: accessLevel.default(defaults.permissions.filesystem),
    gitLocal: accessLevel.default(defaults.permissions.gitLocal),
    gitRemote: accessLevel.default(defaults.permissions.gitRemote),
  }).strict().prefault({}),
  git: z.object({
    protection: z.object({
      forcePush: z.boolean().default(false),
      pushMain: z.boolean().default(false),
      pushDevelop: z.boolean().default(false),
      deleteRemoteBranch: z.boolean().default(false),
      deleteRemoteTag: z.boolean().default(false),
    }).strict().prefault({}),
  }).strict().prefault({}),
  runtime: z.object({
    timeout: z.number().int().min(1).max(2147483647).default(defaults.runtime.timeout),
  }).strict().prefault({}),
  chat: z.object({
    persistProposals: z.boolean().default(false),
  }).strict().optional(),
  routing: z.object({
    semantic: z.object({
      model: z.string().max(200).regex(/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:/@-]+$/),
      timeoutMs: z.number().int().min(100).max(15000).default(4000),
    }).strict().optional(),
  }).strict().optional(),
  workflow: z.object({
    retryOnce: z.boolean().optional(),
    test: z.tuple([
      z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/),
    ]).rest(z.string().max(500).refine((arg) => !/[\u0000-\u001f\u007f]/.test(arg)))
      .refine((argv) => argv.length <= 25, 'Informe até 25 argumentos no comando de teste.'),
  }).strict().optional(),
}).strict();
