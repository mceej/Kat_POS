import { describe, expect, it } from 'vitest';
import { normalizeSupabaseUrl } from './supabase';

describe('normalizeSupabaseUrl', () => {
  it('accepts the full URL, the host alone, or just the project code', () => {
    const want = 'https://zpaqyrddsyvtdndradld.supabase.co';
    expect(normalizeSupabaseUrl(want)).toBe(want);
    expect(normalizeSupabaseUrl(`${want}/`)).toBe(want);
    expect(normalizeSupabaseUrl('zpaqyrddsyvtdndradld.supabase.co')).toBe(want);
    expect(normalizeSupabaseUrl('zpaqyrddsyvtdndradld')).toBe(want);
    expect(normalizeSupabaseUrl(' "zpaqyrddsyvtdndradld" ')).toBe(want);
    expect(normalizeSupabaseUrl('http://127.0.0.1:54321')).toBe('http://127.0.0.1:54321');
  });
  it('rejects empty values', () => {
    expect(normalizeSupabaseUrl('')).toBe('');
    expect(normalizeSupabaseUrl(undefined)).toBe('');
  });
});
