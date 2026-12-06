import type { StandardSchemaV1 } from './standardSchema';

/** Plain structured-clone-safe issue; it travels inside a JSON-RPC error. */
export interface ValidationIssue {
  message: string;
  path?: (string | number)[];
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; issues: ValidationIssue[] };

function normalizeKey(key: unknown): string | number {
  if (typeof key === 'string' || typeof key === 'number') return key;
  if (typeof key === 'object' && key !== null && 'key' in key) {
    return normalizeKey((key as { key: unknown }).key); // PathSegment
  }
  return String(key);
}

function normalizeIssue(issue: unknown): ValidationIssue {
  if (typeof issue !== 'object' || issue === null) {
    return { message: String(issue) };
  }
  const { message, path } = issue as { message?: unknown; path?: unknown };
  const normalized: ValidationIssue = {
    message: typeof message === 'string' ? message : 'Invalid value'
  };
  if (Array.isArray(path) && path.length > 0) {
    normalized.path = path.map(normalizeKey);
  }
  return normalized;
}

function synthetic(message: string): { ok: false; issues: ValidationIssue[] } {
  return { ok: false, issues: [{ message }] };
}

export async function validate<S extends StandardSchemaV1>(
  schema: S,
  value: unknown
): Promise<ValidationResult<StandardSchemaV1.InferOutput<S>>> {
  let result: unknown;
  try {
    result = await schema['~standard'].validate(value);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return synthetic(`Schema threw during validation: ${reason}`);
  }

  if (typeof result !== 'object' || result === null) {
    return synthetic('Schema returned a malformed validation result');
  }
  const { issues } = result as { issues?: unknown };
  if (issues === undefined) {
    if (!('value' in result)) {
      return synthetic('Schema returned a malformed validation result');
    }
    // The schema vouches that `value` is its own output type.
    return { ok: true, value: (result as { value: never }).value };
  }
  if (!Array.isArray(issues) || issues.length === 0) {
    return synthetic('Schema returned a malformed validation result');
  }
  return { ok: false, issues: issues.map(normalizeIssue) };
}
