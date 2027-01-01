import { Injector, runInInjectionContext, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PaymentsFailure } from '../application/payments-gateway';
import type { Page } from '../domain/page';
import type { Result } from '../application/result';
import { loaded, loadedList } from './loaded';

const done = <T>(value: T): Result<T> => ({ kind: 'done', value });
const failed = { kind: 'failed', failure: new PaymentsFailure('unavailable') } as const;
const inPage = <T>(create: () => T): T => runInInjectionContext(TestBed.inject(Injector), create);
const settled = async () => {
  TestBed.tick();
  await Promise.resolve();
  await Promise.resolve();
};

describe('loaded', () => {
  it('reads again when what it depends on changes, and ignores the older answer that comes late', async () => {
    const id = signal('a');
    const answers = new Map<string, (value: Result<string>) => void>();
    const page = inPage(() => loaded(() => new Promise<Result<string>>(resolve => answers.set(id(), resolve))));
    await settled();
    expect(page.loading()).toBe(true);
    id.set('b');
    await settled();
    answers.get('b')?.(done('b'));
    await settled();
    answers.get('a')?.(done('a'));
    await settled();
    expect(page.result()).toEqual(done('b'));
    expect(page.loading()).toBe(false);
  });

  it('asked again: what is shown stays until the answer', async () => {
    let answer: Result<number> = done(1);
    const page = inPage(() => loaded(() => Promise.resolve(answer)));
    await settled();
    answer = failed;
    const again = page.refresh();
    expect(page.result()).toEqual(done(1));
    await again;
    expect(page.result()).toEqual(failed);
  });
});

describe('loadedList', () => {
  const pages: Readonly<Record<string, Page<number>>> = {
    first: { items: [1, 2], next: 'second' },
    second: { items: [3, 4], next: 'third' },
    third: { items: [5] },
  };

  it('adds the pages one after the other, and says where the new items begin', async () => {
    const list = inPage(() => loadedList((after = 'first') => Promise.resolve(done(pages[after] ?? { items: [] }))));
    await settled();
    expect([list.items(), list.hasMore()]).toEqual([[1, 2], true]);
    expect(await list.more()).toBe(2);
    expect(await list.more()).toBe(4);
    expect([list.items(), list.hasMore()]).toEqual([[1, 2, 3, 4, 5], false]);
    expect(await list.more()).toBeUndefined();
  });

  it('a next page that fails keeps what is shown, and can be asked again', async () => {
    let next: Result<Page<number>> = failed;
    const list = inPage(() =>
      loadedList((after?: string) => Promise.resolve(after ? next : done({ items: [1], next: 'second' }))),
    );
    await settled();
    expect(await list.more()).toBeUndefined();
    expect([list.items(), list.moreFailure()]).toEqual([[1], failed.failure]);
    next = done({ items: [2] });
    expect(await list.more()).toBe(1);
    expect([list.items(), list.moreFailure()]).toEqual([[1, 2], undefined]);
  });

  it('other filters while the next page is on its way: it is not added to the new list', async () => {
    const filter = signal('a');
    let release!: (page: Result<Page<string>>) => void;
    const list = inPage(() =>
      loadedList((after?: string) => {
        const name = filter();
        return after
          ? new Promise<Result<Page<string>>>(resolve => (release = resolve))
          : Promise.resolve(done({ items: [name], next: 'more' }));
      }),
    );
    await settled();
    const more = list.more();
    filter.set('b');
    await settled();
    release(done({ items: ['late'] }));
    expect(await more).toBeUndefined();
    expect(list.items()).toEqual(['b']);
  });
});
