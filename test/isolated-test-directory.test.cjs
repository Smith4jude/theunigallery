'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  createIsolatedTestDirectory,
  removeIsolatedTestDirectory,
} = require('./helpers/isolated-test-directory.cjs');

test('test directory cleanup refuses paths outside the OS temp folder', () => {
  assert.throws(
    () => removeIsolatedTestDirectory(path.join(__dirname, '..')),
    /outside the OS temp folder/,
  );
  assert.throws(
    () => removeIsolatedTestDirectory(os.tmpdir()),
    /outside the OS temp folder/,
  );

  const unrelatedTempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'gpc-unrelated-'));
  try {
    assert.throws(
      () => removeIsolatedTestDirectory(unrelatedTempDirectory),
      /not created as an isolated test directory/,
    );
  } finally {
    fs.rmSync(unrelatedTempDirectory, { recursive: true, force: true });
  }
});

test('test directory cleanup removes only its isolated temp directory', () => {
  const directory = createIsolatedTestDirectory('gpc-test-cleanup-');
  removeIsolatedTestDirectory(directory);
  assert.equal(fs.existsSync(directory), false);
});
