import { z } from 'zod';

export const UserApiKeyStatusSchema = z.enum(['active', 'revoked']);
export type UserApiKeyStatus = z.infer<typeof UserApiKeyStatusSchema>;

export const UserApiKeyItemSchema = z.object({
  id: z.string(),
  userId: z.string(),
  userName: z.string().nullable().optional(),
  userEmail: z.string().nullable().optional(),
  name: z.string(),
  keyPrefix: z.string(),
  status: UserApiKeyStatusSchema,
  lastUsedAt: z.string().nullable().default(null),
  expiresAt: z.string().nullable().default(null),
  createdAt: z.string(),
  revokedAt: z.string().nullable().default(null),
});
export type UserApiKeyItem = z.infer<typeof UserApiKeyItemSchema>;

export const UserApiKeyCreateSchema = z.object({
  name: z.string().trim().min(1, '请填写密钥名称').max(80, '密钥名称最多 80 个字符'),
  expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
});
export type UserApiKeyCreate = z.infer<typeof UserApiKeyCreateSchema>;

export const UserApiKeyCreatedResponseSchema = z.object({
  item: UserApiKeyItemSchema,
  plainKey: z.string(),
});
export type UserApiKeyCreatedResponse = z.infer<typeof UserApiKeyCreatedResponseSchema>;
