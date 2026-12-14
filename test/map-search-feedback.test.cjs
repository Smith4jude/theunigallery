'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const moduleUrl = new URL(
  '../react-client/src/lib/mapSearchFeedback.js',
  `file://${path.join(__dirname, 'placeholder').replace(/\\/g, '/')}`,
);

async function loadFeedback() {
  return import(moduleUrl.href);
}

test('searching state explains that nearby search is in progress', async () => {
  const { getMapSearchFeedback } = await loadFeedback();

  assert.deepEqual(getMapSearchFeedback({ status: 'searching' }), {
    status: 'searching',
    message: 'Searching for people nearby…',
    retryable: false,
    transient: false,
  });
});

test('successful search reports the number of people found', async () => {
  const { getMapSearchFeedback } = await loadFeedback();

  assert.deepEqual(getMapSearchFeedback({ status: 'success', count: 4 }), {
    status: 'success',
    message: 'Found 4 people nearby.',
    retryable: false,
    transient: true,
  });
});

test('successful search with one result uses the singular message', async () => {
  const { getMapSearchFeedback } = await loadFeedback();

  assert.deepEqual(getMapSearchFeedback({ status: 'success', count: 1 }), {
    status: 'success',
    message: 'Found 1 person nearby.',
    retryable: false,
    transient: true,
  });
});

test('completed search with no results gives the no-results message', async () => {
  const { getMapSearchFeedback } = await loadFeedback();

  assert.deepEqual(getMapSearchFeedback({ status: 'no-results' }), {
    status: 'no-results',
    message: 'No one nearby right now. Try again later.',
    retryable: false,
    transient: true,
  });
});

test('network failure shows the retryable server message', async () => {
  const { getMapSearchFeedback } = await loadFeedback();

  assert.deepEqual(getMapSearchFeedback({ status: 'network-error' }), {
    status: 'network-error',
    message: "Couldn't reach the server. Please try again.",
    retryable: true,
    transient: true,
  });
});

test('only an explicit search or first recovery result may show feedback', async () => {
  const { shouldShowMapSearchFeedback } = await loadFeedback();

  assert.equal(shouldShowMapSearchFeedback({
    isSearchResult: false,
    searchPending: true,
    recoveryPending: false,
  }), false);
  assert.equal(shouldShowMapSearchFeedback({
    isSearchResult: true,
    searchPending: true,
    recoveryPending: false,
  }), true);
  assert.equal(shouldShowMapSearchFeedback({
    isSearchResult: true,
    searchPending: false,
    recoveryPending: true,
  }), true);
  assert.equal(shouldShowMapSearchFeedback({
    isSearchResult: true,
    searchPending: false,
    recoveryPending: false,
  }), false);
});

test('Map disables the search button and clears transient feedback after five seconds', () => {
  const mapSource = fs.readFileSync(
    path.join(__dirname, '..', 'react-client', 'src', 'pages', 'Map.jsx'),
    'utf8',
  );
  const styles = fs.readFileSync(
    path.join(__dirname, '..', 'react-client', 'src', 'pages', 'Map.css'),
    'utf8',
  );

  assert.match(mapSource, /disabled=\{isSearching\}/);
  assert.match(mapSource, /status: 'searching'/);
  assert.match(mapSource, /setTimeout\(\(\) => setRadarFeedback\(null\), 5000\)/);
  assert.match(mapSource, /className="map-search-retry[^"]*"[\s\S]*?onClick=\{findNearbyCreators\}/);
  assert.match(styles, /map-search-feedback-fade 300ms ease 4\.7s forwards/);
  assert.match(mapSource, /radar:results', \(data\) =>[\s\S]*?current\?\.\(data, true\)/);
  assert.match(mapSource, /radar:update', \(data\) =>[\s\S]*?current\?\.\(data, false\)/);

  // A throttled location update must not cancel the search or surface a
  // rate-limit error; only search-request errors may do that.
  assert.match(mapSource, /result\?\.code !== 'RATE_LIMITED'/);
  assert.doesNotMatch(
    mapSource,
    /code === 'RATE_LIMITED'\) \{[^}]*setIsSearching\(false\)/,
  );

  // Tapping Find Nearby clears the previous attempt's feedback/notice
  // before searching starts.
  const findStart = mapSource.indexOf('function findNearbyCreators()');
  const findEnd = mapSource.indexOf('function selectMapFilter');
  assert.ok(findStart > 0 && findEnd > findStart);
  const findBody = mapSource.slice(findStart, findEnd);
  const clearIndex = findBody.indexOf("setLocationNotice('Your location is used only");
  const searchingIndex = findBody.indexOf('setIsSearching(true)');
  assert.ok(clearIndex > -1 && searchingIndex > clearIndex);
  assert.match(findBody, /setRadarFeedback\(null\)/);
});

test('fallback cooldown does not overwrite search feedback with a rate-limit notice', () => {
  const mapSource = fs.readFileSync(
    path.join(__dirname, '..', 'react-client', 'src', 'pages', 'Map.jsx'),
    'utf8',
  );
  const fallbackStart = mapSource.indexOf('fallbackRef.current = async (position) =>');
  const cooldownEnd = mapSource.indexOf('lastFallbackAtRef.current = now', fallbackStart);

  assert.ok(fallbackStart > 0 && cooldownEnd > fallbackStart);
  assert.doesNotMatch(
    mapSource.slice(fallbackStart, cooldownEnd),
    /setLocationNotice|setIsSearching/,
  );
});
