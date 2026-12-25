import { type AccountDraft, checkDraft, sameDraft } from './payer-draft';

const password = 'a sentence is easier';
const draft: AccountDraft = { firstName: 'Zoé-Hélène', lastName: "O'Connor", email: 'zoe@example.com', password };
const problemsOf = (changes: Partial<AccountDraft>) => {
  const checked = checkDraft({ ...draft, ...changes });
  return checked.ok ? {} : checked.problems;
};

describe('checkDraft', () => {
  it('accepts real names and removes the spaces around them', () => {
    expect(checkDraft({ ...draft, firstName: '  Zoé-Hélène ' })).toEqual({ ok: true, draft });
  });

  it('lists every problem at once', () => {
    expect(problemsOf({ firstName: ' ', lastName: '', email: '', password: '' })).toEqual({
      firstName: 'missing',
      lastName: 'missing',
      email: 'missing',
      password: 'missing',
    });
  });

  it.each([
    [11, { password: 'tooShort' }],
    [12, {}],
    [128, {}],
    [129, { password: 'tooLong' }],
  ])('a password of %i characters: %o', (length, problems) => {
    expect(problemsOf({ password: 'x'.repeat(length) })).toEqual(problems);
  });

  it('counts the characters of a password as a person does, and keeps its spaces', () => {
    expect(problemsOf({ password: 'e\u0301'.repeat(11) })).toEqual({ password: 'tooShort' });
    expect(problemsOf({ password: '😀'.repeat(11) })).toEqual({ password: 'tooShort' });
    expect(checkDraft({ ...draft, password: '  ten chars ' })).toMatchObject({ draft: { password: '  ten chars ' } });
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
