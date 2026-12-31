'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('consent dialog is an accessible modal with focus and scroll handling', () => {
  const modal = read('react-client/src/components/ModalDialog.jsx');
  assert.match(modal, /role="dialog"/);
  assert.match(modal, /aria-modal="true"/);
  assert.match(modal, /Escape/);
  assert.match(modal, /overflow = 'hidden'/);
  assert.match(modal, /previouslyFocused/);
  assert.match(modal, /\.focus\(\)/);
});

test('consent dialog covers storage, comparison, Gemini, retention, errors and deletion', () => {
  const dialog = read('react-client/src/components/FaceMatchConsentDialog.jsx');
  assert.match(dialog, /I agree/);
  assert.match(dialog, /Not now/);

  const text = read('react-client/src/lib/faceMatchConsentText.js');
  assert.match(text, /one reference photo/);
  assert.match(text, /Digital Creators (have )?uploaded/);
  assert.match(text, /automatically in the background when Digital Creators upload new photos/);
  assert.match(text, /Google Gemini/);
  assert.match(text, /kept until/);
  assert.match(text, /can be wrong/);
  assert.match(text, /Delete my reference image/);
  assert.doesNotMatch(text, /\[placeholder/);
  assert.match(text, /LAWYER TO CONFIRM/);
});

test('the same consent dialog gates turning face matching on in Settings and the sheet', () => {
  const settings = read('react-client/src/pages/Settings.jsx');
  assert.match(settings, /FaceMatchConsentDialog/);
  assert.match(settings, /handleFaceMatchToggle/);
  assert.match(settings, /onClick=\{handleFaceMatchToggle\}/);

  const feed = read('react-client/src/components/PostFeedPanel.jsx');
  assert.match(feed, /FaceMatchConsentDialog/);
  assert.match(feed, /setIsFaceConsentOpen\(true\)/);
});
