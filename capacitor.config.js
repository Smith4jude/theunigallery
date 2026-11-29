require('dotenv').config();

const serverUrl = process.env.CAPACITOR_SERVER_URL;
if (!serverUrl) {
  throw new Error('Set CAPACITOR_SERVER_URL to the HTTPS production app/API origin before running Capacitor.');
}

let parsedServerUrl;
try {
  parsedServerUrl = new URL(serverUrl);
} catch {
  throw new Error('CAPACITOR_SERVER_URL must be a valid HTTPS URL.');
}

if (parsedServerUrl.protocol !== 'https:' ||
    parsedServerUrl.hostname.endsWith('.trycloudflare.com') ||
    parsedServerUrl.hostname === 'trycloudflare.com' ||
    parsedServerUrl.username ||
    parsedServerUrl.password ||
    parsedServerUrl.search ||
    parsedServerUrl.hash) {
  throw new Error('CAPACITOR_SERVER_URL must be a production HTTPS URL, not a temporary tunnel.');
}

module.exports = {
  appId: 'com.gpc.app',
  appName: 'TheUniGallery',
  webDir: 'www',
  server: {
    url: parsedServerUrl.toString(),
    cleartext: false,
  },
};
