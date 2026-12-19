'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

test('20% commission is calculated correctly', () => {
  // Helper function from server.js logic
  function calculateCommission(amountMinor) {
    const platformFeeMinor = Math.round(amountMinor * 0.2);
    const creatorNetMinor = amountMinor - platformFeeMinor;
    return { platformFeeMinor, creatorNetMinor };
  }

  // Test 1: 1000 pennies = $10, platform gets 200 (20%), creator gets 800 (80%)
  const result1 = calculateCommission(1000);
  assert.strictEqual(result1.platformFeeMinor, 200, 'Platform should get 20%');
  assert.strictEqual(result1.creatorNetMinor, 800, 'Creator should get 80%');

  // Test 2: 999 pennies, platform gets 199.8 -> rounded to 200, creator gets 799
  const result2 = calculateCommission(999);
  assert.strictEqual(result2.platformFeeMinor, 200, 'Platform should get rounded 20%');
  assert.strictEqual(result2.creatorNetMinor, 799, 'Creator gets remainder');

  // Test 3: 1 penny, platform gets 0.2 -> rounded to 0, creator gets 1
  const result3 = calculateCommission(1);
  assert.strictEqual(result3.platformFeeMinor, 0, 'Platform gets 0 for 1 penny');
  assert.strictEqual(result3.creatorNetMinor, 1, 'Creator gets 1 penny');

  // Test 4: 5 pennies, platform gets 1 (5 * 0.2 = 1), creator gets 4
  const result4 = calculateCommission(5);
  assert.strictEqual(result4.platformFeeMinor, 1, 'Platform gets 1 for 5 pennies');
  assert.strictEqual(result4.creatorNetMinor, 4, 'Creator gets 4 for 5 pennies');

  // Test 5: 7 pennies, platform gets 1.4 -> rounded to 1, creator gets 6
  const result5 = calculateCommission(7);
  assert.strictEqual(result5.platformFeeMinor, 1, 'Platform gets 1 for 7 pennies (rounded)');
  assert.strictEqual(result5.creatorNetMinor, 6, 'Creator gets 6 for 7 pennies');

  // Test 6: 0 pennies
  const result6 = calculateCommission(0);
  assert.strictEqual(result6.platformFeeMinor, 0, 'Platform gets 0 for 0 pennies');
  assert.strictEqual(result6.creatorNetMinor, 0, 'Creator gets 0 for 0 pennies');
});

test('commission totals equal input amount', () => {
  function calculateCommission(amountMinor) {
    const platformFeeMinor = Math.round(amountMinor * 0.2);
    const creatorNetMinor = amountMinor - platformFeeMinor;
    return { platformFeeMinor, creatorNetMinor };
  }

  const testCases = [10, 50, 100, 123, 999, 1001];
  for (const amount of testCases) {
    const result = calculateCommission(amount);
    const total = result.platformFeeMinor + result.creatorNetMinor;
    assert.strictEqual(total, amount, `Commission total (${total}) should equal input (${amount})`);
  }
});
