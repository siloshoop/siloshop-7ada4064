-- Wrong sign-up codes from callers who did not prove the account password are
-- counted separately, so they cannot use up the account owner's own attempts.
ALTER TABLE public.email_verification_codes
  ADD COLUMN IF NOT EXISTS legacy_attempts integer NOT NULL DEFAULT 0;