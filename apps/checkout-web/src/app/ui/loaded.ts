import { computed, effect, type Signal, signal } from '@angular/core';
import type { PaymentsFailure } from '../application/payments-gateway';
import type { Page } from '../domain/page';
import type { Result } from '../application/result';
import { focusKeeper } from './keep-focus';

export interface Loaded<T> {
  /** undefined until the first answer. */
  readonly result: Signal<Result<T> | undefined>;
  readonly loading: Signal<boolean>;
  /** Asks again: what is on the page stays until the answer. */
  readonly refresh: () => Promise<void>;
  /** The same, from a button that the answer can remove: the keyboard does not lose its place. */
  readonly retry: () => Promise<void>;
}

/**
 * What a page reads when it opens, and again when a signal used by `read` changes. To call in a field or a constructor.
 * The last question wins: an older answer that comes late is ignored.
 */
export function loaded<T>(read: () => Promise<Result<T>>): Loaded<T> {
  const result = signal<Result<T> | undefined>(undefined);
  const loading = signal(false);
  const keepFocus = focusKeeper();
  let latest: symbol | undefined;

  const show = async (answer: Promise<Result<T>>) => {
    const question = (latest = Symbol());
    loading.set(true);
    const value = await answer;
    if (question !== latest) return;
    result.set(value);
    loading.set(false);
  };
  const refresh = () => show(read());
  effect(() => {
    const answer = read(); // first, so that the signals it uses are followed
    result.set(undefined);
    void show(answer);
  });
  const retry = async () => {
    if (loading()) return;
    await refresh();
    keepFocus();
  };
  return { result: result.asReadonly(), loading: loading.asReadonly(), refresh, retry };
}

export interface LoadedList<T> extends Loaded<Page<T>> {
  readonly items: Signal<readonly T[]>;
  readonly hasMore: Signal<boolean>;
  readonly loadingMore: Signal<boolean>;
  /** The next page could not be read: what is shown stays. */
  readonly moreFailure: Signal<PaymentsFailure | undefined>;
  /** Adds the next page. Gives the position of its first item, or nothing when it did not come. */
  readonly more: () => Promise<number | undefined>;
}

/** A list read page after page. Another first page (other filters) starts it again. */
export function loadedList<T>(read: (after?: string) => Promise<Result<Page<T>>>): LoadedList<T> {
  const first = loaded(() => read());
  /** The pages that follow this very first page. */
  const added = signal<Page<T> & { readonly after?: Result<Page<T>> | undefined }>({ items: [] });
  const loadingMore = signal(false);
  const moreFailure = signal<PaymentsFailure | undefined>(undefined);
  const list = computed((): Page<T> => {
    const start = first.result();
    if (start?.kind !== 'done') return { items: [] };
    const { after, items, next } = added();
    return after === start ? { items: [...start.value.items, ...items], next } : start.value;
  });

  const more = async (): Promise<number | undefined> => {
    const start = first.result();
    const { items, next } = list();
    if (start?.kind !== 'done' || next === undefined || loadingMore()) return undefined;
    loadingMore.set(true);
    const page = await read(next);
    loadingMore.set(false);
    if (start !== first.result()) return undefined; // the person has asked for something else since
    moreFailure.set(page.kind === 'failed' ? page.failure : undefined);
    if (page.kind === 'failed') return undefined;
    const known = items.slice(start.value.items.length);
    added.set({ after: start, items: [...known, ...page.value.items], next: page.value.next });
    return page.value.items.length > 0 ? items.length : undefined;
  };
  const hasMore = computed(() => list().next !== undefined);
  return { ...first, items: computed(() => list().items), hasMore, loadingMore, moreFailure, more };
}
