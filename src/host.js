import z from '@deepseek-ai/schemastery'

export const Config = z.object({
  rename: z.boolean().default(true).volatile(),
  queue: z.boolean().default(true).volatile(),
})

export function apply() {}
