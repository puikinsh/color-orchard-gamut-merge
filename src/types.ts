import type { Mapping } from './color.js';

export type Side = 'local' | 'incoming';
export type Choice = Side | { fallback: Side; original: Side };
export interface MergeOptions {
  mapping?: Mapping;
  guard?: 'supports' | 'p3';
  resolve?: Choice;
  choices?: Record<string, Choice>;
}
export interface Value {
  fallback: string;
  original: string | null;
  line: number;
  outside: boolean;
  guard: string | null;
}
export interface Token {
  id: string;
  name: string;
  selector: string;
  scope: string;
}
export interface Conflict extends Token {
  local: Value;
  incoming: Value;
}
export interface Change extends Token {
  kind: 'add' | 'update' | 'convert' | 'keep' | 'pending';
  before: Value | null;
  after: Value | null;
}
export interface MergeResult {
  css: string | null;
  conflicts: Conflict[];
  pending: string[];
  changes: Change[];
  warnings: string[];
  stats: { added: number; updated: number; unchanged: number; pending: number };
}
