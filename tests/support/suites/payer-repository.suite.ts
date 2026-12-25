import { randomBytes } from 'node:crypto';
import { expect, type test as baseTest } from '@playwright/test';
import type { PayerRepository } from '@payments-api/application/ports/payer-repository';
import type { Payer } from '@payments-api/domain/payer/payer';
import { Email, PayerId, PersonName } from '@payments-api/domain/payer/value-objects';

/** A valid payer with its own ids: tests never share a row. */
export function aPayer(changes: Partial<Payer> = {}): Payer {
  const unique = randomBytes(6).toString('hex');
  return {
    id: PayerId.parse(`usr_${unique}`),
    firstName: PersonName.parse('Zoé', 'firstName'),
    lastName: PersonName.parse("O'Brien; DROP TABLE app.payers", 'lastName'),
    email: Email.parse(`zoe.${unique}@example.com`),
    providerUserId: `user_m_${unique}`,
    createdAt: new Date('2026-12-18T10:00:00.123Z'),
    ...changes,
  };
}

// One suite for the port PayerRepository, run against the in-memory adapter (unit) and PostgreSQL (persistence).
export function payerRepositorySuite(test: typeof baseTest, adapter: string, repository: () => PayerRepository) {
  test.describe(`PayerRepository contract — ${adapter}`, () => {
    test('a saved payer is read back identical (accents, quotes, milliseconds)', async () => {
      const payer = aPayer();
      expect(await repository().save(payer)).toEqual(payer);
      expect(await repository().findById(payer.id)).toEqual(payer);
    });

    test('a name of 100 characters outside the basic plane is stored whole', async () => {
      const payer = aPayer({ firstName: PersonName.parse('\u{20BB7}'.repeat(100), 'firstName') });
      await repository().save(payer);
      expect(await repository().findById(payer.id)).toEqual(payer);
    });

    test('an unknown id gives undefined', async () => {
      expect(await repository().findById(aPayer().id)).toBeUndefined();
    });

    test('saving the same provider user again returns the payer already stored (retry after a crash)', async () => {
      const payer = aPayer();
      await repository().save(payer);
      const retry = { ...payer, id: aPayer().id, createdAt: new Date('2026-12-18T11:00:00.000Z') };

      expect(await repository().save(retry)).toEqual(payer);
      expect(await repository().findById(retry.id)).toBeUndefined();
    });

    test('one provider user cannot belong to two different people', async () => {
      const payer = aPayer();
      await repository().save(payer);
      const other = aPayer({ providerUserId: payer.providerUserId });

      const error = await repository()
        .save(other)
        .then(
          () => undefined,
          (e: Error) => e,
        );

      expect(error?.message).toBe('Provider user already linked to another payer');
      expect(await repository().findById(other.id)).toBeUndefined();
    });

    test('a payer id is never reused for another provider user', async () => {
      const payer = aPayer();
      await repository().save(payer);
      await expect(repository().save(aPayer({ id: payer.id }))).rejects.toThrow();
      expect(await repository().findById(payer.id)).toEqual(payer);
    });
  });
}
