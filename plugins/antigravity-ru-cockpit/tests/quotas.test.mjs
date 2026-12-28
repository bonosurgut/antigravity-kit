import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUserStatusQuotas } from '../src/ls/quotas.mjs';

test('Subscription Quotas parsing (remainingFraction > 1.0 regression)', async (t) => {
  const nowMs = Date.parse('2026-12-29T00:50:00+03:00');

  await t.test('clamps remainingFraction > 1.0 (e.g. 1.01) to 100% instead of misreading as 1%', () => {
    const parsed = parseUserStatusQuotas(
      {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              {
                bucketId: 'gemini-5h',
                window: '5h',
                remainingFraction: 0.97,
                resetTime: '2026-12-29T04:51:00+03:00',
              },
              {
                bucketId: 'gemini-7d',
                window: 'weekly',
                remainingFraction: 1.01,
                resetTime: '2027-01-03T10:05:00+03:00',
              },
            ],
          },
          {
            displayName: 'Claude Models',
            buckets: [
              {
                bucketId: 'claude-5h',
                window: '5h',
                remainingFraction: 1.0,
                resetTime: '2026-12-29T05:50:00+03:00',
              },
              {
                bucketId: 'claude-7d',
                window: 'weekly',
                remainingFraction: 1.006,
                resetTime: '2027-01-03T10:05:00+03:00',
              },
            ],
          },
        ],
      },
      { nowMs },
    );

    assert.equal(parsed.available, true);
    assert.equal(parsed.gemini.h5.remainingPct, 97);
    assert.equal(parsed.gemini.d7.remainingPct, 100);
    assert.equal(parsed.claude_gpt.h5.remainingPct, 100);
    assert.equal(parsed.claude_gpt.d7.remainingPct, 100);
  });

  await t.test('handles zero, negative, empty strings, and explicit remainingPct safely', () => {
    const parsed = parseUserStatusQuotas(
      {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              {
                bucketId: 'gemini-empty',
                window: '5h',
                remainingFraction: '   ',
                resetTime: 0,
              },
              {
                bucketId: 'gemini-neg',
                window: 'weekly',
                remainingFraction: -0.05,
                resetTime: '2027-01-03T10:05:00+03:00',
              },
            ],
          },
          {
            displayName: 'Claude Models',
            buckets: [
              {
                bucketId: 'claude-pct',
                window: '5h',
                remainingPct: 101,
                resetTime: '2026-12-29T05:50:00+03:00',
              },
              {
                bucketId: 'claude-proto3-zero',
                window: 'weekly',
                resetTime: '2027-01-03T10:05:00+03:00',
              },
            ],
          },
        ],
      },
      { nowMs },
    );

    assert.equal(parsed.gemini.h5, null);
    assert.equal(parsed.gemini.d7.remainingPct, 0);
    assert.equal(parsed.claude_gpt.h5.remainingPct, 100);
    assert.equal(parsed.claude_gpt.d7.remainingPct, 0);
  });
});
