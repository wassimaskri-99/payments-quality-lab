/** Characters as the contract (JSON Schema `maxLength`) and PostgreSQL (`char_length`) count them: "𠮷" is one, not two. */
export const lengthOf = (raw: string): number => [...raw].length;
