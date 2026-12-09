'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const isolatedDirectories = new Set();

function createIsolatedTestDirectory(prefix) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  isolatedDirectories.add(path.resolve(directory));
  return directory;
}

function removeIsolatedTestDirectory(directory) {
  const tempRoot = path.resolve(os.tmpdir());
  const resolvedDirectory = path.resolve(directory);
  const relativePath = path.relative(tempRoot, resolvedDirectory);
  if (!relativePath ||
      relativePath === '..' ||
      relativePath.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativePath)) {
    throw new Error('Refusing to remove a test directory outside the OS temp folder.');
  }
  if (!isolatedDirectories.has(resolvedDirectory)) {
    throw new Error('Refusing to remove a directory not created as an isolated test directory.');
  }
  fs.rmSync(resolvedDirectory, { recursive: true, force: true });
  isolatedDirectories.delete(resolvedDirectory);
}

module.exports = {
  createIsolatedTestDirectory,
  removeIsolatedTestDirectory,
};
