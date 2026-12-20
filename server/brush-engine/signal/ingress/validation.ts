import { createHash } from 'node:crypto';
import { canonicalize } from 'json-canonicalize';
import type { JsonValue } from '../../../../shared/signals.js';

export class SignalError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 503, public code: string, message: string) { super(message); }
}
export function assertSignal(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new SignalError(422, code, message);
}
export function record(value: unknown): Record<string, unknown> {
  assertSignal(value && typeof value === 'object' && !Array.isArray(value), 'INVALID_SIGNAL', '信号必须是 JSON 对象。');
  return value as Record<string, unknown>;
}
export function text(value: unknown, label: string, maximum = 256): string {
  assertSignal(typeof value === 'string' && value.trim().length > 0 && value.length <= maximum, 'INVALID_SIGNAL', `${label}必填，最多 ${maximum} 个字符。`);
  return value;
}
export function optionalText(value: unknown, label: string, maximum = 256): string | null { return value === undefined || value === null ? null : text(value, label, maximum); }
export function timestamp(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  assertSignal(typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000, 'INVALID_TIMESTAMP', '发生时间必须是有效 UTC 毫秒时间，未知时留空。');
  return value;
}
export function checkedJson(value: unknown): JsonValue {
  const pending = [{ value, depth: 0 }];
  let nodes = 0;
  while (pending.length) {
    const entry = pending.pop()!;
    assertSignal(++nodes <= 10000 && entry.depth <= 32, 'STRUCTURE_TOO_LARGE', '信号结构超过深度或节点数限制。');
    if (typeof entry.value === 'string') {
      assertSignal(!/-----BEGIN [A-Z ]*PRIVATE KEY-----|Bearer\s+[A-Za-z0-9._~+/-]{20,}|\b(?:sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9_]{20,})/.test(entry.value), 'SENSITIVE_CONTENT', '内容疑似包含凭据，请移除后重新提交。');
      continue;
    }
    if (entry.value === null || typeof entry.value === 'boolean') continue;
    if (typeof entry.value === 'number') {
      assertSignal(Number.isFinite(entry.value) && Math.abs(entry.value) <= Number.MAX_SAFE_INTEGER, 'UNSAFE_NUMBER', 'JSON 数值超出准确范围，标识必须使用字符串。');
    } else {
      assertSignal(entry.value && typeof entry.value === 'object', 'INVALID_JSON_VALUE', '内容包含不支持的 JSON 值。');
      for (const [key, item] of Object.entries(entry.value)) {
        assertSignal(!['__proto__', 'prototype', 'constructor'].includes(key), 'UNSAFE_PROPERTY', '内容包含不允许的属性。');
        assertSignal(!/^(authorization|cookie|password|token|access_token|secret|api_key|private_key)$/i.test(key), 'SENSITIVE_CONTENT', '内容包含凭据字段，请移除后重新提交。');
        pending.push({ value: item, depth: entry.depth + 1 });
      }
    }
  }
  return value as JsonValue;
}
export function digest(value: unknown): string { return createHash('sha256').update(canonicalize(value)).digest('hex'); }
export { transaction } from '../../../brush-infrastructure/persistence/sqlite/transaction.js';
