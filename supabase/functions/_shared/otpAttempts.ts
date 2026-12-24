// Wrong sign-up codes are counted in two separate tallies: callers who proved
// the account password spend the owner's tries; everyone else spends a separate
// tally, so a stranger can never lock the owner out of their own code.
export const MAX_CODE_ATTEMPTS = 5;

export type OtpRecord = { attempts: number; legacy_attempts: number };

export const otpAttemptTally = (record: OtpRecord, provedPassword: boolean) => {
  const column = provedPassword ? ("attempts" as const) : ("legacy_attempts" as const);
  const used = record[column] ?? 0;
  return { column, used, locked: used >= MAX_CODE_ATTEMPTS };
};
