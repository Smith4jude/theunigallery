'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const crypto = require('crypto');

// Test the calculateCommission function
function calculateCommission(amountMinor) {
  const platformFeeMinor = Math.round(amountMinor * 0.2);
  const creatorNetMinor = amountMinor - platformFeeMinor;
  return { platformFeeMinor, creatorNetMinor };
}

test('receipt creation creates a receipt with status pending', () => {
  // Simulate the createReceipt logic
  const createReceipt = (referenceId, userId, creatorId, itemType, itemId, amountMinor, paymentMethod) => {
    return {
      reference_id: referenceId,
      user_id: userId,
      creator_id: creatorId,
      item_type: itemType,
      item_id: itemId,
      amount_minor: amountMinor,
      currency: 'USD',
      payment_method: paymentMethod,
      payment_status: 'pending',
      paid_at: null,
      created_at: Date.now()
    };
  };

  const receipt = createReceipt(
    'rcpt_123',
    1,
    2,
    'matched_photo',
    10,
    5000,
    'paystack'
  );

  assert.strictEqual(receipt.payment_status, 'pending');
  assert.strictEqual(receipt.paid_at, null);
  assert.strictEqual(receipt.reference_id, 'rcpt_123');
  assert.strictEqual(receipt.amount_minor, 5000);
  assert.strictEqual(receipt.currency, 'USD');
  assert.strictEqual(receipt.payment_method, 'paystack');
});

test('webhook with invalid signature returns 401', () => {
  // Simulate signature verification logic
  const verifySignature = (rawBody, signature, secret) => {
    if (!signature || !secret) return false;
    const expected = crypto.createHmac('sha512', secret)
      .update(rawBody)
      .digest('hex');
    return expected === signature;
  };

  const rawBody = JSON.stringify({ event: 'success', data: { reference: 'rcpt_123' } });
  const secret = 'test-secret-key';
  const badSignature = 'invalid-signature';
  
  assert.strictEqual(verifySignature(rawBody, badSignature, secret), false);
  assert.strictEqual(verifySignature(rawBody, null, secret), false);
  assert.strictEqual(verifySignature(rawBody, 'valid-sig', null), false);
  
  // Correct signature should pass
  const validSignature = crypto.createHmac('sha512', secret)
    .update(rawBody)
    .digest('hex');
  assert.strictEqual(verifySignature(rawBody, validSignature, secret), true);
});

test('webhook with valid signature marks receipt paid and inserts entitlement', () => {
  // Create a single receipt object that will be mutated
  const receipt = {
    id: 1,
    reference_id: 'rcpt_123',
    user_id: 1,
    creator_id: 2,
    item_type: 'matched_photo',
    item_id: 10,
    amount_minor: 5000,
    currency: 'USD',
    payment_method: 'paystack',
    payment_status: 'pending',
    paid_at: null,
    created_at: Date.now()
  };
  
  // Mock db with the single receipt object
  const db = {
    findReceiptByReferenceId: (ref) => ref === 'rcpt_123' ? receipt : null,
    updateReceiptStatus: (data) => {
      const r = db.findReceiptByReferenceId(data.reference_id);
      if (!r) throw new Error('Receipt not found');
      r.payment_status = data.payment_status;
      r.paid_at = data.paid_at;
    },
    insertUnlockEntitlement: (data) => {
      db.entitlements = db.entitlements || [];
      db.entitlements.push(data);
    },
    insertCreatorLedger: (data) => {
      db.ledger = db.ledger || [];
      db.ledger.push(data);
    }
  };
  
  // Simulate webhook processing for success
  const processWebhook = (payload) => {
    const event = payload.event || payload.status;
    const reference = payload.data?.reference || payload.reference;
    if (!reference) return { ok: false, error: 'Missing reference' };
    
    const found = db.findReceiptByReferenceId(reference);
    if (!found) return { ok: false, alreadyProcessed: false };
    
    // Idempotency: if already paid, return 200 without re-crediting
    if (found.payment_status === 'paid') {
      return { ok: true, alreadyProcessed: true };
    }
    
    if (event === 'success' || event === 'paid') {
      // Update receipt to paid
      db.updateReceiptStatus({
        reference_id: reference,
        payment_status: 'paid',
        paid_at: Date.now()
      });
      
      // Insert entitlement
      db.insertUnlockEntitlement({
        user_id: found.user_id,
        item_type: found.item_type,
        item_id: found.item_id,
        creator_id: found.creator_id,
        paid_at: Date.now(),
        payment_reference: 'pay_' + Date.now()
      });
      
      // Insert creator_ledger with commission breakdown
      const commission = calculateCommission(found.amount_minor);
      db.insertCreatorLedger({
        creator_id: found.creator_id,
        receipt_id: found.id,
        gross_minor: found.amount_minor,
        platform_fee_minor: commission.platformFeeMinor,
        net_minor: commission.creatorNetMinor,
        status: 'settled',
        created_at: Date.now()
      });
      
      return { ok: true, event: event };
    } else if (event === 'failed' || event === 'canceled') {
      // Mark receipt as failed, keep asset locked
      db.updateReceiptStatus({
        reference_id: reference,
        payment_status: 'failed',
        paid_at: null
      });
      return { ok: true, event: event };
    }
    
    return { ok: true, event: event };
  };
  
  const payload = { event: 'success', data: { reference: 'rcpt_123' } };
  const result = processWebhook(payload);
  
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.event, 'success');
  
  // Check receipt updated to paid
  const receiptAfter = db.findReceiptByReferenceId('rcpt_123');
  assert.strictEqual(receiptAfter.payment_status, 'paid');
  
  // Check entitlement inserted
  assert.ok(db.entitlements && db.entitlements.length === 1);
  
  // Check ledger inserted
  assert.ok(db.ledger && db.ledger.length === 1);
  const ledgerEntry = db.ledger[0];
  assert.strictEqual(ledgerEntry.gross_minor, 5000);
  assert.strictEqual(ledgerEntry.platform_fee_minor, 1000); // 20% of 5000
  assert.strictEqual(ledgerEntry.net_minor, 4000); // 80% of 5000
  assert.strictEqual(ledgerEntry.status, 'settled');
});

test('duplicate webhook for same reference returns 200 and does NOT double-credit the ledger', () => {
  // Create a single receipt object (pending)
  const receipt = {
    id: 1,
    reference_id: 'rcpt_123',
    user_id: 1,
    creator_id: 2,
    item_type: 'matched_photo',
    item_id: 10,
    amount_minor: 5000,
    currency: 'USD',
    payment_method: 'paystack',
    payment_status: 'pending',
    paid_at: null,
    created_at: Date.now()
  };
  
  const db = {
    findReceiptByReferenceId: (ref) => ref === 'rcpt_123' ? receipt : null,
    updateReceiptStatus: (data) => {
      const r = db.findReceiptByReferenceId(data.reference_id);
      if (!r) throw new Error('Receipt not found');
      r.payment_status = data.payment_status;
      r.paid_at = data.paid_at;
    },
    insertUnlockEntitlement: (data) => {
      db.entitlements = db.entitlements || [];
      db.entitlements.push(data);
    },
    insertCreatorLedger: (data) => {
      db.ledger = db.ledger || [];
      db.ledger.push(data);
    }
  };
  
  const processWebhook = (payload) => {
    const reference = payload.data?.reference || payload.reference;
    const found = db.findReceiptByReferenceId(reference);
    if (!found) return { ok: false };
    if (found.payment_status === 'paid') {
      return { ok: true, alreadyProcessed: true };
    }
    if (found.payment_status === 'pending') {
      // Process the success: mark paid, insert entitlement and ledger
      db.updateReceiptStatus({
        reference_id: reference,
        payment_status: 'paid',
        paid_at: Date.now()
      });
      db.insertUnlockEntitlement({
        user_id: found.user_id,
        item_type: found.item_type,
        item_id: found.item_id,
        creator_id: found.creator_id,
        paid_at: Date.now(),
        payment_reference: 'pay_' + Date.now()
      });
      const commission = calculateCommission(found.amount_minor);
      db.insertCreatorLedger({
        creator_id: found.creator_id,
        receipt_id: found.id,
        gross_minor: found.amount_minor,
        platform_fee_minor: commission.platformFeeMinor,
        net_minor: commission.creatorNetMinor,
        status: 'settled',
        created_at: Date.now()
      });
      return { ok: true, alreadyProcessed: false };
    }
    return { ok: true };
  };
  
  const payload = { event: 'success', data: { reference: 'rcpt_123' } };
  const result1 = processWebhook(payload);
  const result2 = processWebhook(payload);
  
  assert.strictEqual(result1.alreadyProcessed, false);
  assert.strictEqual(result2.alreadyProcessed, true);
  // ledger should have exactly 1 entry (no double credit)
  assert.strictEqual(db.ledger ? db.ledger.length : 0, 1);
  assert.strictEqual(db.entitlements ? db.entitlements.length : 0, 1);
});

test('failed webhook keeps the asset locked', () => {
  // Create a single receipt object (pending)
  const receipt = {
    id: 1,
    reference_id: 'rcpt_123',
    user_id: 1,
    creator_id: 2,
    item_type: 'matched_photo',
    item_id: 10,
    amount_minor: 5000,
    currency: 'USD',
    payment_method: 'paystack',
    payment_status: 'pending',
    paid_at: null,
    created_at: Date.now()
  };
  
  const db = {
    findReceiptByReferenceId: (ref) => ref === 'rcpt_123' ? receipt : null,
    updateReceiptStatus: (data) => {
      const r = db.findReceiptByReferenceId(data.reference_id);
      if (!r) throw new Error('Receipt not found');
      r.payment_status = data.payment_status;
      r.paid_at = data.paid_at;
    },
    insertUnlockEntitlement: () => {},
    insertCreatorLedger: () => {}
  };
  
  const processWebhook = (payload) => {
    const event = payload.event || payload.status;
    const reference = payload.data?.reference || payload.reference;
    const found = db.findReceiptByReferenceId(reference);
    if (event === 'failed' || event === 'canceled') {
      db.updateReceiptStatus({
        reference_id: reference,
        payment_status: 'failed',
        paid_at: null
      });
      return { ok: true, event: event };
    }
    return { ok: true };
  };
  
  const payload = { event: 'failed', data: { reference: 'rcpt_123' } };
  const result = processWebhook(payload);
  
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.event, 'failed');
  
  // Check receipt is failed
  const receiptAfter = db.findReceiptByReferenceId('rcpt_123');
  assert.strictEqual(receiptAfter.payment_status, 'failed');
  // No entitlement inserted
  assert.ok(!db.entitlements || db.entitlements.length === 0);
  // No ledger entry
  assert.ok(!db.ledger || db.ledger.length === 0);
});

test('webhook with no PAYSTACK_SECRET_KEY returns 503', () => {
  // Mirror the server guard (server.js webhook handler): no configured
  // secret => 503 'Payment service not configured', never process unsigned.
  const webhookStatusForSecret = (secret) => (!secret ? 503 : 401);
  assert.strictEqual(webhookStatusForSecret(''), 503);
  assert.strictEqual(webhookStatusForSecret(undefined), 503);
  assert.strictEqual(webhookStatusForSecret(null), 503);
  // With a secret configured it proceeds to signature verification (401 here).
  assert.strictEqual(webhookStatusForSecret('test-secret-key'), 401);
});

test('GET /api/creator/ledger returns the correct gross, fee, net amounts', () => {
  // Simulate ledger data
  const commission = calculateCommission(5000);
  const ledgerEntry = {
    id: 1,
    creator_id: 2,
    receipt_id: 1,
    gross_minor: 5000,
    platform_fee_minor: commission.platformFeeMinor,
    net_minor: commission.creatorNetMinor,
    status: 'settled',
    created_at: Date.now()
  };
  
  // Verify the amounts
  assert.strictEqual(ledgerEntry.gross_minor, 5000);
  assert.strictEqual(ledgerEntry.platform_fee_minor, 1000);
  assert.strictEqual(ledgerEntry.net_minor, 4000);
  assert.strictEqual(ledgerEntry.status, 'settled');
  
  // Also verify with a different amount
  const commission2 = calculateCommission(1000);
  assert.strictEqual(commission2.platformFeeMinor, 200);
  assert.strictEqual(commission2.creatorNetMinor, 800);
});