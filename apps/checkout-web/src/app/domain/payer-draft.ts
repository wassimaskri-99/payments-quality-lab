// What the person typed, checked with the rules of contracts/payments-api.yaml (CreateAccountRequest) before any call.
export interface PayerDraft {
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
}

/** The password goes to the API and nowhere else: it is kept apart from what the application remembers. */
export interface AccountDraft extends PayerDraft {
  readonly password: string;
}

export type AccountField = keyof AccountDraft;
export type FieldProblem = 'missing' | 'tooShort' | 'tooLong' | 'invalid';
export type DraftProblems = Readonly<Partial<Record<AccountField, FieldProblem>>>;
export type DraftCheck =
  { readonly ok: true; readonly draft: AccountDraft } | { readonly ok: false; readonly problems: DraftProblems };

const MAX_NAME = 100;
const MAX_EMAIL = 254;
const MIN_PASSWORD = 12;
const MAX_PASSWORD = 128;
// the format "email" of the contract, as the API checks it: words separated by single dots, then a domain name
const WORD = "[a-z0-9!#$%&'*+/=?^_`{|}~-]+";
const LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
const EMAIL = new RegExp(`^${WORD}(?:\\.${WORD})*@(?:${LABEL}\\.)+${LABEL}$`, 'i');

function nameProblem(value: string): FieldProblem | undefined {
  if (value === '') return 'missing';
  return value.length > MAX_NAME ? 'tooLong' : undefined;
}

function emailProblem(value: string): FieldProblem | undefined {
  if (value === '') return 'missing';
  if (value.length > MAX_EMAIL) return 'tooLong';
  return EMAIL.test(value) ? undefined : 'invalid';
}

/** Counted as the API does: characters after NFKC, so that "é" is one, however the keyboard makes it. */
export function passwordProblem(value: string): FieldProblem | undefined {
  if (value === '') return 'missing';
  const { length } = [...value.normalize('NFKC')];
  if (length < MIN_PASSWORD) return 'tooShort';
  return length > MAX_PASSWORD ? 'tooLong' : undefined;
}

/** Spaces around a value are a slip of the keyboard, not part of the name. In a password they count. */
export function checkDraft(raw: AccountDraft): DraftCheck {
  const names = { firstName: raw.firstName.trim(), lastName: raw.lastName.trim() };
  const draft = { ...names, email: raw.email.trim(), password: raw.password };
  const found = {
    firstName: nameProblem(draft.firstName),
    lastName: nameProblem(draft.lastName),
    email: emailProblem(draft.email),
    password: passwordProblem(draft.password),
  };
  const problems = Object.fromEntries(Object.entries(found).filter(([, problem]) => problem !== undefined));
  return Object.keys(problems).length === 0 ? { ok: true, draft } : { ok: false, problems };
}

export const sameDraft = (a: PayerDraft, b: PayerDraft): boolean =>
  a.firstName === b.firstName && a.lastName === b.lastName && a.email === b.email;
