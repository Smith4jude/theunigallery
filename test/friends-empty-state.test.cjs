'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const moduleUrl = new URL(
  '../react-client/src/lib/friendsEmptyState.js',
  `file://${path.join(__dirname, 'placeholder').replace(/\\/g, '/')}`,
);

async function loadEmptyState() {
  return import(moduleUrl.href);
}

test('hidden users get the sharing prompt and action', async () => {
  const { getFriendsFilterEmptyState } = await loadEmptyState();

  assert.deepEqual(
    getFriendsFilterEmptyState({
      isSharingActive: false,
      friendCount: 0,
      nearbyFriendCount: 0,
      radarSearchCompleted: false,
      isSearching: false,
      isSearchActive: false,
    }),
    {
      key: 'sharing-off',
      message: "You're hidden. Turn on sharing to see friends nearby.",
      buttonLabel: 'Turn on Sharing',
      action: 'sharing',
      icon: 'eyeOff',
    },
  );
});

test('users with no friends get the Find Friends prompt and action', async () => {
  const { getFriendsFilterEmptyState } = await loadEmptyState();

  assert.deepEqual(
    getFriendsFilterEmptyState({
      isSharingActive: true,
      friendCount: 0,
      nearbyFriendCount: 0,
      radarSearchCompleted: true,
      isSearching: false,
      isSearchActive: false,
    }),
    {
      key: 'no-friends',
      message: "You haven't added friends yet.",
      buttonLabel: 'Find Friends',
      action: 'find-friends',
      icon: 'userPlus',
    },
  );
});

test('friends not found after a completed search get the Try Again action', async () => {
  const { getFriendsFilterEmptyState } = await loadEmptyState();

  assert.deepEqual(
    getFriendsFilterEmptyState({
      isSharingActive: true,
      friendCount: 2,
      nearbyFriendCount: 0,
      radarSearchCompleted: true,
      isSearching: false,
      isSearchActive: false,
    }),
    {
      key: 'no-friends-nearby',
      message: 'None of your friends are on the map right now.',
      buttonLabel: 'Try Again',
      action: 'retry-search',
      icon: 'refresh',
    },
  );
});

test('nearby empty state is not shown before or during a radar search', async () => {
  const { getFriendsFilterEmptyState } = await loadEmptyState();
  const options = {
    isSharingActive: true,
    friendCount: 2,
    nearbyFriendCount: 0,
    radarSearchCompleted: false,
    isSearching: false,
    isSearchActive: false,
  };

  assert.equal(getFriendsFilterEmptyState(options), null);
  assert.equal(getFriendsFilterEmptyState({
    ...options,
    radarSearchCompleted: true,
    isSearching: true,
  }), null);
  assert.equal(getFriendsFilterEmptyState({
    ...options,
    radarSearchCompleted: true,
    isSearchActive: true,
  }), null);
  assert.equal(getFriendsFilterEmptyState({
    ...options,
    friendCount: null,
  }), null);
});

test('Map renders the selected empty-state message and full-width action', () => {
  const mapSource = fs.readFileSync(
    path.join(__dirname, '..', 'react-client', 'src', 'pages', 'Map.jsx'),
    'utf8',
  );
  const styles = fs.readFileSync(
    path.join(__dirname, '..', 'react-client', 'src', 'pages', 'Map.css'),
    'utf8',
  );

  assert.match(mapSource, /className="map-friends-empty-card"/);
  assert.match(mapSource, /<span>\{friendsEmptyState\.message\}<\/span>/);
  assert.match(mapSource, /<span>\{friendsEmptyState\.buttonLabel\}<\/span>/);
  assert.match(mapSource, /<Icon name=\{friendsEmptyState\.icon\}/);
  assert.match(styles, /\.map-friends-empty-card__button\s*\{[^}]*width:\s*100%;/s);
  assert.match(styles, /\.map-friends-empty-card__button\s*\{[^}]*min-height:\s*44px;/s);
});
