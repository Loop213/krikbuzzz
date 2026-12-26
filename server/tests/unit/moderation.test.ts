import { describe, it, expect } from 'vitest';
import { chatRateLimiter, checkBlocklist } from '../../src/services/moderation.js';

describe('moderation & rate limit unit tests', () => {
  it('blocks abusive words and obfuscated variants', () => {
    expect(checkBlocklist('you are a fucking idiot').flagged).toBe(true);
    expect(checkBlocklist('what a b1tch move').flagged).toBe(true);
    expect(checkBlocklist('go kill yourself').flagged).toBe(true);
    expect(checkBlocklist('f*ck this bowler').flagged).toBe(true);
  });

  it('allows normal cricket banter including Hinglish fan messages', () => {
    expect(checkBlocklist('What a massive SIX by Kohli!').flagged).toBe(false);
    expect(checkBlocklist('Bumrah is bowling absolute fire today').flagged).toBe(false);
    expect(checkBlocklist('Prediction locked: 11+ runs this over!').flagged).toBe(false);
    expect(checkBlocklist('Tough over for the bowler, got smashed').flagged).toBe(false);
    expect(checkBlocklist('Kya shot maara bhai!').flagged).toBe(false);
    expect(checkBlocklist('Sharma ji OP batting kar rahe hain').flagged).toBe(false);
    expect(checkBlocklist('Agla over 15+ pakka, full confidence').flagged).toBe(false);
  });

  it('enforces max 5 messages per 10 seconds per user', () => {
    chatRateLimiter.reset('u-test');
    const t0 = 1_000_000;
    for (let i = 0; i < 5; i++) {
      expect(chatRateLimiter.check('u-test', t0 + i * 100).allowed).toBe(true);
    }
    const sixth = chatRateLimiter.check('u-test', t0 + 1000);
    expect(sixth.allowed).toBe(false);
    expect(sixth.retryAfterMs).toBeGreaterThan(0);

    // Different user is unaffected
    expect(chatRateLimiter.check('u-other', t0 + 1000).allowed).toBe(true);

    // After 10 seconds window passes, user can send again
    expect(chatRateLimiter.check('u-test', t0 + 10_001).allowed).toBe(true);
  });
});
