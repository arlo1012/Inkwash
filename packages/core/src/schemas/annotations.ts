import { z } from 'zod';

/**
 * Author review note anchored to one or more consecutive paragraphs.
 * Notes live on the document (not on a single revision) and are re-anchored to the
 * current HEAD by matching the paragraph texts captured at creation time.
 */
export const DocumentNoteSchema = z.object({
  id: z.string().min(1),
  body: z.string().max(4000),
  /** Optional exact text the author highlighted when creating the note. */
  quote: z.string().max(2000).optional(),
  /** Paragraph texts (in order) at the moment the note was created / last re-anchored. */
  anchorTexts: z.array(z.string()).min(1).max(60),
  /** 1-based paragraph numbers at creation / last re-anchor (hint only). */
  anchorFrom: z.number().int().min(1),
  anchorTo: z.number().int().min(1),
  revisionId: z.string().optional(),
  resolved: z.boolean().default(false),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DocumentNote = z.infer<typeof DocumentNoteSchema>;
