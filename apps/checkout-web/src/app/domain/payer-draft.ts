// What the person typed, checked with the rules of contracts/payments-api.yaml (CreateUserRequest) before any call.
export interface PayerDraft {
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
}

export type PayerField = keyof PayerDraft;
export type FieldProblem = 'missing' | 'tooLong' | 'invalid';
export type DraftProblems = Readonly<Partial<Record<PayerField, FieldProblem>>>;
export type DraftCheck =
  { readonly ok: true; readonly draft: PayerDraft } | { readonly ok: false; readonly problems: DraftProblems };

const MAX_NAME = 100;
const MAX_EMAIL = 254;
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

/** Spaces around a value are a slip of the keyboard, not part of the name. */
export function checkDraft(raw: PayerDraft): DraftCheck {
  const draft = { firstName: raw.firstName.trim(), lastName: raw.lastName.trim(), email: raw.email.trim() };
  const found = {
    firstName: nameProblem(draft.firstName),
    lastName: nameProblem(draft.lastName),
    email: emailProblem(draft.email),
  };
  const problems = Object.fromEntries(Object.entries(found).filter(([, problem]) => problem !== undefined));
  return Object.keys(problems).length === 0 ? { ok: true, draft } : { ok: false, problems };
}

export const sameDraft = (a: PayerDraft, b: PayerDraft): boolean =>
  a.firstName === b.firstName && a.lastName === b.lastName && a.email === b.email;
