// ─────────────────────────────────────────────────────────────
//  Shared config for the overlay, control panel and broadcaster.
// ─────────────────────────────────────────────────────────────
export const CONFIG = {
  firebase: {
    // Firebase console → Realtime Database → the URL at the top of the Data tab
    databaseURL: 'https://obs-league-draft-default-rtdb.firebaseio.com',
    // Firebase console → Project settings → General → Web API Key
    apiKey: 'AIzaSyAXL7fpMe7QCY-hdp4hy-9X71RXGK6KmN8',
  },

  // Default channel. Override per-URL with ?ch=name (e.g. two streams at once).
  channel: 'main',
};

export function channel() {
  return new URLSearchParams(location.search).get('ch') || CONFIG.channel;
}
