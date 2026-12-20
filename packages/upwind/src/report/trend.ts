import * as z from '@stayingupwind/core/schema';

const count = z.number().int().nonnegative();
const change = z.object({
  name: z.string(),
  check: z.string(),
  change: z.string(),
  review: z.boolean(),
});
export const trendSchema = z
  .object({
    createdAt: z.iso.datetime(),
    commit: z.string().nullable(),
    deliveries: count,
    passthrough: count,
    cacheAnswers: count,
    hits: count,
    bytes: count.nullable(),
    failures: count,
    changes: z.array(change),
  })
  .refine((point) => point.passthrough <= point.deliveries && point.hits <= point.cacheAnswers);
export type Trend = z.infer<typeof trendSchema>;
