'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const moduleUrl = new URL(
  '../react-client/src/lib/nearbyFilter.js',
  `file://${path.join(__dirname, 'placeholder').replace(/\\/g, '/')}`,
);

async function loadFilter() {
  return import(moduleUrl.href);
}

const loadedResults = [
  { id: 11, businessName: 'Ada Studio', username: 'ada-studio' },
  { id: 12, name: 'Bob Student', username: 'bob' },
  { id: 13, businessName: 'Cory Shoots', username: 'cory' },
  { id: 14, name: 'Dee Student', username: 'dee' },
];

test('map filter pills only narrow already-loaded results', async () => {
  const { filterNearbyUsers } = await loadFilter();
  const snapshot = loadedResults.map((user) => ({ ...user }));

  assert.deepEqual(
    filterNearbyUsers(loadedResults, '', 'all').map((user) => user.id),
    [11, 12, 13, 14],
  );
  assert.deepEqual(
    filterNearbyUsers(loadedResults, '', 'creators').map((user) => user.id),
    [11, 13],
  );
  assert.deepEqual(
    filterNearbyUsers(loadedResults, '', 'friends').map((user) => user.id),
    [12, 14],
  );
  // Exact-username search still applies on top of the loaded results.
  assert.deepEqual(
    filterNearbyUsers(loadedResults, 'ADA-STUDIO', 'creators').map((user) => user.id),
    [11],
  );
  assert.deepEqual(
    filterNearbyUsers(loadedResults, 'ada-studio', 'friends'),
    [],
  );
  // Filtering never mutates or clears the loaded result set.
  assert.deepEqual(loadedResults, snapshot);
});

test('selecting a filter pill never starts a radar search', () => {
  const mapSource = fs.readFileSync(
    path.join(__dirname, '..', 'react-client', 'src', 'pages', 'Map.jsx'),
    'utf8',
  );
  const start = mapSource.indexOf('function selectMapFilter');
  const end = mapSource.indexOf('async function confirmBlockTarget');
  assert.ok(start > 0 && end > start, 'selectMapFilter should be locatable');
  const handler = mapSource.slice(start, end);

  assert.match(handler, /setMapFilter\(nextFilter\)/);
  assert.doesNotMatch(handler, /radar:query/);
  assert.doesNotMatch(handler, /findNearbyCreators\(/);
  assert.doesNotMatch(handler, /setIsSearching/);
  assert.doesNotMatch(handler, /setCreators\(\[\]\)/);
  assert.doesNotMatch(handler, /startWatchRef|fallbackRef/);
  assert.doesNotMatch(handler, /locationConsentRef/);

  // Radar queries themselves always ask for everything; pills filter after.
  assert.doesNotMatch(mapSource, /filter: mapFilterRef\.current/);
  assert.ok((mapSource.match(/filter: 'all'/g) || []).length >= 3);
});
