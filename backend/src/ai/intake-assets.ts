import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const aliasesSchema = z.object({
  materials: z.record(z.string(), z.array(z.string())),
  finishes: z.record(z.string(), z.array(z.string())),
});
export const aliases = aliasesSchema.parse(
  JSON.parse(
    readFileSync(join(__dirname, 'assets/aliases.json'), 'utf8'),
  ) as unknown,
);
export const intakePrompt = readFileSync(
  join(__dirname, 'assets/service-prompt-r5.md'),
  'utf8',
);
export const currentOptionsPrompt = readFileSync(
  join(__dirname, 'assets/current-options-r1.md'),
  'utf8',
);
