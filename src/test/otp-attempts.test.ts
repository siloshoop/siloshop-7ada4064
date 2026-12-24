import { describe, expect, it } from "vitest";
import { MAX_CODE_ATTEMPTS, otpAttemptTally } from "../../supabase/functions/_shared/otpAttempts";

// Rule: only someone who proved the account password can use up the owner's
// five sign-up code tries; everyone else spends a separate tally.
describe("sign-up code attempt tallies", () => {
  it("keeps the owner's tries when a stranger has used up theirs", () => {
    const afterAttack = { attempts: 0, legacy_attempts: MAX_CODE_ATTEMPTS };
    expect(otpAttemptTally(afterAttack, false).locked).toBe(true);
    expect(otpAttemptTally(afterAttack, true)).toEqual({ column: "attempts", used: 0, locked: false });
  });

  it("locks the owner only after five wrong codes entered with the password", () => {
    expect(otpAttemptTally({ attempts: 4, legacy_attempts: 0 }, true).locked).toBe(false);
    expect(otpAttemptTally({ attempts: 5, legacy_attempts: 0 }, true).locked).toBe(true);
    expect(otpAttemptTally({ attempts: 5, legacy_attempts: 0 }, false)).toEqual({ column: "legacy_attempts", used: 0, locked: false });
  });
});
