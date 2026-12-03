import { z } from 'zod';

export const CreditsSummarySchema = z.object({
  balance: z.number().int().min(0),
  totalEarned: z.number().int().min(0),
  totalSpent: z.number().int().min(0),
  checkedInToday: z.boolean(),
  currentStreak: z.number().int().min(0),
  nextCheckinReward: z.number().int().min(0),
  billingEnabled: z.boolean(),
});
export type CreditsSummary = z.infer<typeof CreditsSummarySchema>;

export const CheckinResponseSchema = z.object({
  ok: z.boolean(),
  alreadyCheckedIn: z.boolean(),
  creditsAwarded: z.number().int().min(0),
  streakDays: z.number().int().min(0),
  balance: z.number().int().min(0),
});
export type CheckinResponse = z.infer<typeof CheckinResponseSchema>;

export const CreditLedgerKindSchema = z.enum([
  'signup_bonus',
  'daily_checkin',
  'usage_charge',
  'admin_adjust',
  'refund',
]);
export type CreditLedgerKind = z.infer<typeof CreditLedgerKindSchema>;

export const TokenSourceSchema = z.enum(['upstream', 'estimated']);
export type TokenSource = z.infer<typeof TokenSourceSchema>;

export const EngineOperationSchema = z.enum(['scan', 'surgical', 'surgical-batch', 'rewrite']);
export type EngineOperation = z.infer<typeof EngineOperationSchema>;

export const CallLogStatusSchema = z.enum(['ok', 'error', 'cancelled']);
export type CallLogStatus = z.infer<typeof CallLogStatusSchema>;

export const CreditLedgerCallSummarySchema = z.object({
  id: z.number().int(),
  operation: EngineOperationSchema,
  modelId: z.string().nullable().default(null),
  modelName: z.string().nullable().default(null),
  status: CallLogStatusSchema,
  totalTokens: z.number().int().min(0),
  elapsedMs: z.number().int().min(0),
});
export type CreditLedgerCallSummary = z.infer<typeof CreditLedgerCallSummarySchema>;

export const CreditLedgerItemSchema = z.object({
  id: z.number().int(),
  userId: z.string(),
  delta: z.number().int(),
  balanceAfter: z.number().int().min(0),
  kind: CreditLedgerKindSchema,
  refType: z.string().nullable().default(null),
  refId: z.string().nullable().default(null),
  note: z.string().default(''),
  actorUserId: z.string().nullable().default(null),
  createdAt: z.string(),
  callLog: CreditLedgerCallSummarySchema.nullable().optional(),
});
export type CreditLedgerItem = z.infer<typeof CreditLedgerItemSchema>;

export const CallLogItemSchema = z.object({
  id: z.number().int(),
  requestId: z.string(),
  userId: z.string().nullable().default(null),
  userName: z.string().nullable().default(null),
  userEmail: z.string().nullable().default(null),
  modelId: z.string().nullable().default(null),
  modelName: z.string().nullable().default(null),
  operation: EngineOperationSchema,
  status: CallLogStatusSchema,
  httpStatus: z.number().int(),
  errorCode: z.string().nullable().default(null),
  inputChars: z.number().int().min(0),
  outputChars: z.number().int().min(0),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
  tokenSource: TokenSourceSchema,
  creditsCharged: z.number().int().min(0),
  queueWaitMs: z.number().int().min(0),
  elapsedMs: z.number().int().min(0),
  upstreamVersion: z.string().nullable().default(null),
  clientIp: z.string().nullable().default(null),
  createdAt: z.string(),
});
export type CallLogItem = z.infer<typeof CallLogItemSchema>;

export const UsageBillingSummarySchema = z.object({
  modelId: z.string(),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
  tokenSource: TokenSourceSchema,
  creditsCharged: z.number().int().min(0),
  balanceAfter: z.number().int().min(0).nullable().optional(),
});
export type UsageBillingSummary = z.infer<typeof UsageBillingSummarySchema>;

export const CreditsPolicySettingsSchema = z.object({
  billingEnabled: z.boolean().default(true),
  signupBonusCredits: z.number().int().min(0).max(1000000),
  dailyCheckinCredits: z.number().int().min(0).max(100000),
  dailyCheckinStreakBonus: z.number().int().min(0).max(10000),
  dailyCheckinMaxCredits: z.number().int().min(0).max(100000),
});
export type CreditsPolicySettings = z.infer<typeof CreditsPolicySettingsSchema>;
