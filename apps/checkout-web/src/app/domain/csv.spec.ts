import { toCsv } from './csv';

describe('toCsv', () => {
  it('a mark for the encoding, semicolons, one line for each row', () => {
    expect(
      toCsv([
        ['Nom', 'Montant'],
        ['Zoé', '42,50'],
      ]),
    ).toBe('\uFEFFNom;Montant\r\nZoé;42,50\r\n');
  });

  it.each([
    ['a semicolon', 'a;b', '"a;b"'],
    ['quotes', 'the "best"', '"the ""best"""'],
    ['a new line', 'a\nb', '"a\nb"'],
    ['an apostrophe or a comma: nothing to do', "O'Connor, Zoé", "O'Connor, Zoé"],
  ])('%s', (_, text, written) => {
    expect(toCsv([[text]])).toBe(`\uFEFF${written}\r\n`);
  });

  it.each(['=1+1', '+33', '-2', '@SUM(A1)', '\t=1', '\r=1'])('%j is a text, never a formula', text => {
    expect(toCsv([[text]])).toContain(`'${text}`);
  });

  it('a formula with quotes is a text too', () => {
    expect(toCsv([['=HYPERLINK("http://example.com";"x")']])).toBe(
      '\uFEFF"\'=HYPERLINK(""http://example.com"";""x"")"\r\n',
    );
  });
});
