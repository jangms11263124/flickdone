import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SchemaObject } from 'ajv';
import type { Policy, Aliases } from './policy-types.js';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const DATASET = resolve(ROOT, 'evaluation/datasets');
export const jsonFile = <T = unknown>(path: string): T =>
  JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as T;
type ExtractionSchema = SchemaObject & {
  properties: {
    items: { items: { properties: { quantity: { maximum: number } } } };
  };
};
export const rawSchema = jsonFile<ExtractionSchema>(
  resolve(ROOT, 'assets/extraction-candidate-schema.json'),
);
// The original int64 maximum cannot survive a JS JSON parse/stringify roundtrip.
// Use the service's agreed quantity limit in BOTH generation and validation.
rawSchema.title = 'intake_service_v1_1';
rawSchema.properties.items.items.properties.quantity.maximum = 10000;
export const candidatePrompt = readFileSync(
  resolve(ROOT, 'assets/candidate-prompt.md'),
  'utf8',
);
export const servicePrompt = readFileSync(
  resolve(ROOT, 'assets/service-prompt-r5.md'),
  'utf8',
);
export const aliases = jsonFile<Aliases>(resolve(ROOT, 'assets/aliases.json'));
export const policy = jsonFile<Policy>(
  resolve(ROOT, 'assets/pricing-policy.json'),
);

/** Only unsupported schema keywords change; caller's validation schema remains intact. */
export function toServerSchema<T>(schema: T): T {
  const value = structuredClone(schema);
  function visit(node: unknown): void {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    const object = node as Record<string, unknown>;
    delete object.uniqueItems;
    for (const key of [
      'properties',
      'patternProperties',
      '$defs',
      'definitions',
      'dependentSchemas',
    ]) {
      for (const child of Object.values(object[key] ?? {})) visit(child);
    }
    for (const key of [
      'items',
      'additionalProperties',
      'contains',
      'not',
      'if',
      'then',
      'else',
      'propertyNames',
    ])
      visit(object[key]);
    for (const key of ['allOf', 'anyOf', 'oneOf', 'prefixItems'])
      if (Array.isArray(object[key]))
        for (const child of object[key]) visit(child);
  }
  visit(value);
  return value;
}
