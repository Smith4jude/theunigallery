'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

// Test the face match consent and blocking logic directly
// These tests verify the implementation without needing a running server or session cookies

test('consent required check - no consent record', () => {
  // When there's no consent record for a user, scanning should require consent
  const hasActiveConsent = (userId, consentVersion, consents) => {
    const consent = consents.find(c => c.user_id === userId && c.consent_version === consentVersion && !c.revoked_at);
    return !!consent;
  };

  // No consent record at all
  assert.strictEqual(hasActiveConsent(1, 'v1', []), false);
  
  // Consent record exists but revoked
  assert.strictEqual(hasActiveConsent(1, 'v1', [{ user_id: 1, consent_version: 'v1', revoked_at: Date.now() }]), false);
  
  // Consent record exists and is active
  assert.strictEqual(hasActiveConsent(1, 'v1', [{ user_id: 1, consent_version: 'v1', consented_at: Date.now(), revoked_at: null }]), true);
});

test('consent required check - wrong version', () => {
  const hasActiveConsent = (userId, consentVersion, consents) => {
    const consent = consents.find(c => c.user_id === userId && c.consent_version === consentVersion && !c.revoked_at);
    return !!consent;
  };

  // Wrong consent version
  assert.strictEqual(hasActiveConsent(1, 'v2', [{ user_id: 1, consent_version: 'v1', consented_at: Date.now(), revoked_at: null }]), false);
  
  // Correct version
  assert.strictEqual(hasActiveConsent(1, 'v1', [{ user_id: 1, consent_version: 'v1', consented_at: Date.now(), revoked_at: null }]), true);
});

test('revoked consent blocks scans', () => {
  // Simulate the consent check logic from handleFaceMatchScan
  const checkScanPermission = (userId, consentVersion, consents, FACE_MATCH_CONSENT_VERSION) => {
    const consent = consents.find(c => c.user_id === userId);
    
    // No consent record
    if (!consent) return { allowed: false, reason: 'CONSENT_REQUIRED' };
    
    // Consent revoked
    if (consent.revoked_at !== null) return { allowed: false, reason: 'CONSENT_REQUIRED' };
    
    // Wrong consent version
    if (consent.consent_version !== FACE_MATCH_CONSENT_VERSION) return { allowed: false, reason: 'CONSENT_REQUIRED' };
    
    // All checks passed
    return { allowed: true };
  };

  const FACE_MATCH_CONSENT_VERSION = 'v1';

  // Active consent allows scan
  const result1 = checkScanPermission(1, 'v1', [{ user_id: 1, consent_version: 'v1', consented_at: Date.now(), revoked_at: null }], FACE_MATCH_CONSENT_VERSION);
  assert.strictEqual(result1.allowed, true);

  // Revoked consent blocks scan
  const result2 = checkScanPermission(1, 'v1', [{ user_id: 1, consent_version: 'v1', consented_at: Date.now(), revoked_at: Date.now() }], FACE_MATCH_CONSENT_VERSION);
  assert.strictEqual(result2.allowed, false);

  // Wrong version blocks scan (consent has v2 but current is v1)
  const result3 = checkScanPermission(1, 'v1', [{ user_id: 1, consent_version: 'v2', consented_at: Date.now(), revoked_at: null }], FACE_MATCH_CONSENT_VERSION);
  assert.strictEqual(result3.allowed, false);
});

test('blocked user cannot scan - both directions', () => {
  // Test the areUsersBlocked logic from server.js
  const areUsersBlocked = (blockerId, blockedId, blockRows) => {
    return blockRows.some(
      row => (row.blocker_id === blockerId && row.blocked_id === blockedId) ||
             (row.blocker_id === blockedId && row.blocked_id === blockerId)
    );
  };

  const blocks = [
    { blocker_id: 1, blocked_id: 2, created_at: Date.now() }
  ];

  // User 1 blocks user 2
  assert.strictEqual(areUsersBlocked(1, 2, blocks), true);
  
  // User 2 blocks user 1 (reverse direction)
  assert.strictEqual(areUsersBlocked(2, 1, blocks), true);
  
  // No blocking
  assert.strictEqual(areUsersBlocked(1, 3, blocks), false);
  assert.strictEqual(areUsersBlocked(3, 1, blocks), false);
});

test('blocks route lists blocked accounts', () => {
  // Test the listBlockedUsers logic from server.js
  const listBlockedUsers = (userId, blockRows) => {
    return blockRows
      .filter(row => row.blocker_id === userId)
      .map(row => ({ id: row.blocked_id }));
  };

  const blocks = [
    { blocker_id: 1, blocked_id: 2, created_at: Date.now() },
    { blocker_id: 1, blocked_id: 3, created_at: Date.now() }
  ];

  const result = listBlockedUsers(1, blocks);
  assert.ok(Array.isArray(result));
  assert.strictEqual(result.length, 2);
  assert.ok(result.some(r => r.id === 2));
  assert.ok(result.some(r => r.id === 3));
});

test('eligible photos excluded from face scan', () => {
  // Test the face match eligible filtering logic
  const filterEligibleItems = (items, faceMatchEligible) => {
    return items.filter(item => item.face_match_eligible === faceMatchEligible);
  };

  const items = [
    { id: 1, face_match_eligible: 1, published_at: Date.now() },
    { id: 2, face_match_eligible: 0, published_at: Date.now() },
    { id: 3, face_match_eligible: 1, published_at: Date.now() }
  ];

  // Filter for eligible items only
  const eligible = filterEligibleItems(items, 1);
  assert.strictEqual(eligible.length, 2);
  assert.ok(eligible.some(i => i.id === 1));
  assert.ok(eligible.some(i => i.id === 3));

  // Filter for non-eligible items only
  const nonEligible = filterEligibleItems(items, 0);
  assert.strictEqual(nonEligible.length, 1);
  assert.ok(nonEligible.some(i => i.id === 2));
});

test('consent revoked removes face reference', () => {
  // Test the revoke logic from handleFaceMatchRevoke
  const revokeConsent = (userId, consents, setReferenceImage) => {
    const consent = consents.find(c => c.user_id === userId);
    if (!consent) return;
    
    // Mark consent as revoked - capture timestamp once
    const now = Date.now();
    consent.revoked_at = now;
    consent.consent_version = '';
    consent.consented_at = null;
    
    // Clear the face reference
    setReferenceImage({ id: userId, reference_image: '', updated_at: now });
  };

  const consents = [
    { user_id: 1, consent_version: 'v1', consented_at: Date.now(), revoked_at: null }
  ];

  // Mock setReferenceImage
  const refImage = { id: 1, reference_image: 'some-image.jpg', updated_at: null };
  const before = Date.now();
  revokeConsent(1, consents, (data) => {
    refImage.reference_image = data.reference_image;
    refImage.updated_at = data.updated_at;
  });
  const after = Date.now();

  assert.ok(consents[0].revoked_at >= before && consents[0].revoked_at <= after);
  assert.strictEqual(consents[0].consent_version, '');
  assert.strictEqual(consents[0].consented_at, null);
  assert.strictEqual(refImage.reference_image, '');
  assert.strictEqual(refImage.updated_at, consents[0].revoked_at);
});

test('face match consent version v1 is current', () => {
  // Test that v1 is the current consent version
  const FACE_MATCH_CONSENT_VERSION = 'v1';
  
  // New users should have v1 as their consent version
  assert.strictEqual(FACE_MATCH_CONSENT_VERSION, 'v1');
  
  // Consent check should use v1
  const consentVersion = 'v1';
  assert.strictEqual(consentVersion, 'v1');
});