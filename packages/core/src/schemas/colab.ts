import { z } from 'zod';

export const AdminColabProfileSchema = z.object({
  name: z.string(),
  balanceCu: z.number().nullable(),
  usageRate: z.number().nullable(),
  activeAssignments: z.number().int().nonnegative(),
  sessions: z.array(z.string()),
  updatedAt: z.number().int().nonnegative(),
  error: z.string().nullable().optional(),
});
export type AdminColabProfile = z.infer<typeof AdminColabProfileSchema>;

export const AdminColabRecipeSchema = z.object({
  id: z.string(),
  label: z.string(),
  gpuSession: z.string(),
  notebookCmd: z.string(),
});
export type AdminColabRecipe = z.infer<typeof AdminColabRecipeSchema>;

export const AdminColabHealthSchema = z.object({
  version: z.string().nullable().optional(),
  gpu: z.string().nullable().optional(),
  vramAllocatedGb: z.number().nullable().optional(),
  dpoAdapterMounted: z.boolean().optional(),
  zqMounted: z.boolean().optional(),
});
export type AdminColabHealth = z.infer<typeof AdminColabHealthSchema>;

export const AdminColabPhaseSchema = z.enum(['idle', 'grabbing', 'booting', 'ready']);
export type AdminColabPhase = z.infer<typeof AdminColabPhaseSchema>;

export const AdminColabActiveSchema = z.object({
  phase: AdminColabPhaseSchema,
  launcherRunning: z.boolean(),
  gpuSessionAllocated: z.boolean(),
  recipeId: z.string(),
  recipeLabel: z.string(),
  profile: z.string().nullable(),
  tmuxSession: z.string(),
  gpuSession: z.string(),
  colabUrl: z.string().nullable(),
  healthOk: z.boolean(),
  health: AdminColabHealthSchema.nullable(),
  notebookCmd: z.string(),
  startedAt: z.number().int().nullable(),
  logTail: z.string(),
});
export type AdminColabActive = z.infer<typeof AdminColabActiveSchema>;

export const AdminColabStatusSchema = z.object({
  configured: z.boolean(),
  profiles: z.array(AdminColabProfileSchema),
  recipes: z.array(AdminColabRecipeSchema),
  active: AdminColabActiveSchema.nullable(),
  stopped: z
    .object({
      tmux: z.array(z.string()),
      colab: z.array(z.string()),
    })
    .optional(),
});
export type AdminColabStatus = z.infer<typeof AdminColabStatusSchema>;

export const AdminColabStartBodySchema = z.object({
  profile: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/, '无效的 Colab 账号名称'),
  recipeId: z.enum(['v25', 'v24c']).default('v25'),
});
export type AdminColabStartBody = z.infer<typeof AdminColabStartBodySchema>;

export const AdminColabStopBodySchema = z.object({
  profile: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/, '无效的 Colab 账号名称')
    .optional(),
  recipeId: z.enum(['v25', 'v24c']).optional(),
});
export type AdminColabStopBody = z.infer<typeof AdminColabStopBodySchema>;
