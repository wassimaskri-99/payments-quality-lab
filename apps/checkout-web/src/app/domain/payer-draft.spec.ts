import { checkDraft, type PayerDraft, sameDraft } from './payer-draft';

const draft: PayerDraft = { firstName: 'Zoé-Hélène', lastName: "O'Connor", email: 'zoe@example.com' };
const problemsOf = (changes: Partial<PayerDraft>) => {
  const checked = checkDraft({ ...draft, ...changes });
  return checked.ok ? {} : checked.problems;
};

describe('checkDraft', () => {
  it('accepts real names and removes the spaces around them', () => {
    expect(checkDraft({ ...draft, firstName: '  Zoé-Hélène ' })).toEqual({ ok: true, draft });
  });

  it('lists every problem at once', () => {
    expect(problemsOf({ firstName: ' ', lastName: '', email: '' })).toEqual({
      firstName: 'missing',
      lastName: 'missing',
      email: 'missing',
    });
  });

  it('has the limits of the contract: 100 characters for a name, 254 for an email', () => {
    const email = (length: number) => `${'a'.repeat(length - '@example.com'.length)}@example.com`;
    expect(problemsOf({ firstName: 'a'.repeat(100), lastName: 'b'.repeat(100), email: email(254) })).toEqual({});
    expect(problemsOf({ firstName: 'a'.repeat(101), lastName: 'b'.repeat(101), email: email(255) })).toEqual({
      firstName: 'tooLong',
      lastName: 'tooLong',
      email: 'tooLong',
    });
  });

  it.each([
    'zoe',
    'zoe@',
    '@example.com',
    'zoe@example',
    'zoe l@example.com',
    'a@@b.co',
    'a@b..co',
    '.a@b.co',
    'zoé@example.com',
  ])('refuses the email "%s"', email => {
    expect(problemsOf({ email })).toEqual({ email: 'invalid' });
  });
});

it.each(['alex.smith+shop@example.co.uk', "o'connor@example.com", 'a@b.co'])('accepts the email "%s"', email => {
  expect(problemsOf({ email })).toEqual({});
});

describe('sameDraft', () => {
  it.each(['firstName', 'lastName', 'email'] as const)('sees a change of %s', field => {
    expect(sameDraft(draft, { ...draft })).toBe(true);
    expect(sameDraft(draft, { ...draft, [field]: 'other' })).toBe(false);
  });
});
