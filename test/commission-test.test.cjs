'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

// calculateCommission: 20% platform fee, rounded half up
// Formula: platformFeeMinor = floor((amountMinor * 2 + 5) / 10)
// This gives "rounded half up" behavior: fractional .5+ rounds up
function calculateCommission(amountMinor) {
  const platformFeeMinor = Math.floor((amountMinor * 2 + 5) / 10);
  const creatorNetMinor = amountMinor - platformFeeMinor;
  return { platformFeeMinor, creatorNetMinor };
}

// Test: 20% commission is calculated correctly with rounded half up
test('20% commission is calculated correctly', () => {
  // Test 1: 1000 pennies = $10, platform gets 200 (20%), creator gets 800 (80%)
  const result1 = calculateCommission(1000);
  assert.strictEqual(result1.platformFeeMinor, 200, 'Platform should get 20%');
  assert.strictEqual(result1.creatorNetMinor, 800, 'Creator should get 80%');

  // Test 2: 999 pennies, platform gets 199.8 -> rounded half up to 200, creator gets 799
  const result2 = calculateCommission(999);
  assert.strictEqual(result2.platformFeeMinor, 200, 'Platform should get rounded 20%');
  assert.strictEqual(result2.creatorNetMinor, 799, 'Creator gets remainder');

  // Test 3: 1 penny, platform gets 0.2 -> rounded half up to 0, creator gets 1
  const result3 = calculateCommission(1);
  assert.strictEqual(result3.platformFeeMinor, 0, 'Platform gets 0 for 1 penny');
  assert.strictEqual(result3.creatorNetMinor, 1, 'Creator gets 1 penny');

  // Test 4: 5 pennies, platform gets 1 (5 * 0.2 = 1), creator gets 4
  const result4 = calculateCommission(5);
  assert.strictEqual(result4.platformFeeMinor, 1, 'Platform gets 1 for 5 pennies');
  assert.strictEqual(result4.creatorNetMinor, 4, 'Creator gets 4 for 5 pennies');

  // Test 5: 7 pennies, platform gets 1.4 -> rounded half up to 1, creator gets 6
  const result5 = calculateCommission(7);
  assert.strictEqual(result5.platformFeeMinor, 1, 'Platform gets 1 for 7 pennies (rounded)');
  assert.strictEqual(result5.creatorNetMinor, 6, 'Creator gets 6 for 7 pennies');

  // Test 6: 0 pennies
  const result6 = calculateCommission(0);
  assert.strictEqual(result6.platformFeeMinor, 0, 'Platform gets 0 for 0 pennies');
  assert.strictEqual(result6.creatorNetMinor, 0, 'Creator gets 0 for 0 pennies');
});

// Test: rounding rule — verify "rounded half up" behavior
test('commission rounding rule: half up', () => {
  // These test the "rounded half up" specifically:
  // - amountMinor=3: 20% = 0.6 → rounds up to 1
  // - amountMinor=4: 20% = 0.8 → rounds up to 1
  // - amountMinor=5: 20% = 1.0 → exactly 1 (no fractional part)
  // - amountMinor=6: 20% = 1.2 → rounds down to 1
  // - amountMinor=8: 20% = 1.6 → rounds up to 2 (fractional .6 >= .5)
  // - amountMinor=10: 20% = 2.0 → exactly 2

  // half-up: 3 pennies → 0.6 → rounds up to 1
  const r3 = calculateCommission(3);
  assert.strictEqual(r3.platformFeeMinor, 1, '3 pennies: 20% = 0.6 → rounds up to 1');
  assert.strictEqual(r3.creatorNetMinor, 2, '3 pennies: creator gets 2');

  // half-up: 4 pennies → 0.8 → rounds up to 1
  const r4 = calculateCommission(4);
  assert.strictEqual(r4.platformFeeMinor, 1, '4 pennies: 20% = 0.8 → rounds up to 1');
  assert.strictEqual(r4.creatorNetMinor, 3, '4 pennies: creator gets 3');

  // exact: 5 pennies → 1.0 → exactly 1
  const r5 = calculateCommission(5);
  assert.strictEqual(r5.platformFeeMinor, 1, '5 pennies: 20% = 1.0 → exactly 1');
  assert.strictEqual(r5.creatorNetMinor, 4, '5 pennies: creator gets 4');

  // half-up: 8 pennies → 1.6 → rounds up to 2 (fractional .6 >= .5)
  const r8 = calculateCommission(8);
  assert.strictEqual(r8.platformFeeMinor, 2, '8 pennies: 20% = 1.6 → rounds up to 2');
  assert.strictEqual(r8.creatorNetMinor, 6, '8 pennies: creator gets 6');

  // exact: 10 pennies → 2.0 → exactly 2
  const r10 = calculateCommission(10);
  assert.strictEqual(r10.platformFeeMinor, 2, '10 pennies: 20% = 2.0 → exactly 2');
  assert.strictEqual(r10.creatorNetMinor, 8, '10 pennies: creator gets 8');
});

// Test: commission totals equal input amount
test('commission totals equal input amount', () => {
  const testCases = [10, 50, 100, 123, 999, 1001];
  for (const amount of testCases) {
    const result = calculateCommission(amount);
    const total = result.platformFeeMinor + result.creatorNetMinor;
    assert.strictEqual(total, amount, `Commission total (${total}) should equal input (${amount})`);
  }
});
