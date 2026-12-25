import { checkAmount } from './amount';

describe('checkAmount', () => {
  it.each([
    ['25', 2500],
    ['25,5', 2550],
    ['25.05', 2505],
    ['0,29', 29],
    ['0,01', 1],
    [' 1 000,00 € ', 100_000],
    ['1\u202f000', 100_000],
    ['10\u00a0000,00\u00a0€', 1_000_000],
    ['10000', 1_000_000],
  ])('reads "%s" as %i cents', (typed, cents) => {
    expect(checkAmount(typed)).toEqual({ ok: true, cents });
  });

  it.each([
    ['', 'missing'],
    ['  ', 'missing'],
    ['0', 'tooSmall'],
    ['0,00', 'tooSmall'],
    ['10000,01', 'tooLarge'],
    ['99999999999999999999', 'tooLarge'],
    ['-5', 'invalid'],
    ['25,505', 'invalid'],
    ['1e3', 'invalid'],
    ['1.000,00', 'invalid'],
    ['25 50', 'invalid'],
    ['1 2', 'invalid'],
    ['1 0000', 'invalid'],
    ['1000 000', 'invalid'],
    ['1 000 00', 'invalid'],
    ['1  000', 'invalid'],
    ['0 100', 'invalid'],
    ['1 000 ,50', 'invalid'],
    ['25, 50', 'invalid'],
    ['1\t000', 'invalid'],
    ['1 000 000', 'tooLarge'],
    ['€', 'missing'],
    ['vingt', 'invalid'],
    [',5', 'invalid'],
  ])('refuses "%s": %s', (typed, problem) => {
    expect(checkAmount(typed)).toEqual({ ok: false, problem });
  });
});
