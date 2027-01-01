import { checkPasswordChange } from './password-change';

const current = 'a sentence is easier';
const next = 'another sentence to remember';

describe('checkPasswordChange', () => {
  it('two different passwords, the new one long enough: nothing to say', () => {
    expect(checkPasswordChange({ current, next })).toEqual({});
    expect(checkPasswordChange({ current: 'old rule', next: 'x'.repeat(12) })).toEqual({});
  });

  it.each([
    ['nothing typed', '', '', { current: 'missing', next: 'missing' }],
    ['no current password', '', next, { current: 'missing' }],
    ['11 characters', current, 'x'.repeat(11), { next: 'tooShort' }],
    ['129 characters', current, 'x'.repeat(129), { next: 'tooLong' }],
    ['the same one', current, current, { next: 'same' }],
    ['the same one, typed on another keyboard', 'caf\u00e9 au lait 1', 'cafe\u0301 au lait 1', { next: 'same' }],
  ])('%s', (_, typed, chosen, problems) => {
    expect(checkPasswordChange({ current: typed, next: chosen })).toEqual(problems);
  });
});
