const { net, powerMonitor } = require('electron');

const logger = require('../util/logger');
const windowManager = require('../windows/windowManager');
const { EVENT } = require('../ipc/channels');

/**
 * Sleep/wake and network transitions.
 *
 * This is the failure a laptop-based planner hits daily: close the lid at the
 * depot, open it at the office, and the socket is dead while the UI still looks
 * connected — the bearer expired during suspend, so the reconnect loops on a
 * stale token. The web app already refreshes on `visibilitychange`, but a
 * desktop window that never lost visibility never fires it.  The shell knows
 * the machine actually slept, so it tells the app to refresh and reconnect.
 */

const RECONNECT_GRACE_MS = 1500;

let started = false;
let wasOnline = true;
let pollTimer = null;

function notifyResume(reason) {
  logger.info('power: resume', reason);
  // Small delay: on wake the NIC is usually not up yet, and an immediate
  // refresh just burns a failed request.
  setTimeout(() => windowManager.broadcast(EVENT.POWER_RESUME, { reason }), RECONNECT_GRACE_MS);
}

function emitOnlineStatus(online) {
  if (online === wasOnline) return;
  wasOnline = online;

  logger.info('power: network', online ? 'online' : 'offline');
  windowManager.broadcast(EVENT.ONLINE_STATUS, { online });

  if (online) notifyResume('network');
}

function start() {
  if (started) return;
  started = true;

  powerMonitor.on('resume', () => notifyResume('resume'));
  powerMonitor.on('unlock-screen', () => notifyResume('unlock-screen'));
  powerMonitor.on('user-did-become-active', () => notifyResume('user-active'));

  wasOnline = net.isOnline();

  // Electron exposes no event for connectivity, and `navigator.onLine` inside a
  // renderer only reports whether an interface exists — not whether the
  // platform is reachable.  A cheap poll from the main process is enough to
  // drive the offline banner and the reconnect.
  pollTimer = setInterval(() => emitOnlineStatus(net.isOnline()), 5000);
}

function stop() {
  clearInterval(pollTimer);
  pollTimer = null;
  started = false;
}

module.exports = { RECONNECT_GRACE_MS, start, stop, emitOnlineStatus };
