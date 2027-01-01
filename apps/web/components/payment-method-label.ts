'use client';

import { useEffect, useState } from 'react';
import type { PaymentMethod } from '@/lib/api';

/**
 * The API does not say which test method a stored method is (every one reads
 * "Fake •••• 4242"), so this browser remembers the label of the ones it saved.
 * Display only; never used for real providers.
 */
const TEST_LABELS_KEY = 'openjim.testMethodLabels';

function readTestLabels(): Record<string, string> {
  try {
    return JSON.parse(window.localStorage.getItem(TEST_LABELS_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

export function rememberTestLabel(methodId: string, label: string) {
  try {
    window.localStorage.setItem(TEST_LABELS_KEY, JSON.stringify({ ...readTestLabels(), [methodId]: label }));
  } catch {
    // Storage can be unavailable (private mode); the generic label is shown instead.
  }
}

/** Pass a value that changes after a method is saved to read the labels again. */
export function useTestLabels(refresh: unknown = 0): Record<string, string> {
  const [labels, setLabels] = useState<Record<string, string>>({});
  useEffect(() => setLabels(readTestLabels()), [refresh]);
  return labels;
}

export function methodLabel(method: Pick<PaymentMethod, 'id' | 'kind' | 'brand' | 'last4'> & { provider?: string }, testLabels: Record<string, string> = {}): string {
  const known = method.provider === 'fake' ? testLabels[method.id] : undefined;
  if (known) return known;
  const kind = method.kind === 'bank_debit' ? 'bank account' : method.kind;
  const name = [method.brand, kind].filter(Boolean).join(' ');
  return method.last4 ? `${name} ending ${method.last4}` : name;
}
