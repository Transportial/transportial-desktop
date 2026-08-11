const { app } = require('electron');

const logger = require('../util/logger');

/**
 * Periodic performance sample into the shell log.
 *
 * "The app is slow on machine X" is undiagnosable from here: no console, no
 * profiler, no screen share with a driver at a depot. This drops one line per
 * interval into desktop.log — per-process CPU and working set — so a log file
 * from the field says whether the time is going to a renderer (the web app),
 * the GPU process (drivers/acceleration) or the main process (the shell), and
 * whether it is constant or spikes.
 */

const SAMPLE_INTERVAL_MS = 5 * 60 * 1000;

/** Above this total, the sample logs as a warning so it stands out. */
const HIGH_CPU_PERCENT = 50;

let timer = null;

/**
 * Pure: flattens `app.getAppMetrics()` output into one loggable line.
 *
 * @param {Array<{type: string, cpu?: {percentCPUUsage?: number}, memory?: {workingSetSize?: number}}>} metrics
 * @returns {{totalCpuPercent: number, line: string}}
 */
function summarise(metrics) {
  const entries = (Array.isArray(metrics) ? metrics : []).map((metric) => ({
    type: metric.type || 'Unknown',
    cpuPercent: Math.round((metric.cpu?.percentCPUUsage || 0) * 10) / 10,
    memoryMb: Math.round((metric.memory?.workingSetSize || 0) / 1024),
  }));

  const totalCpuPercent =
    Math.round(entries.reduce((sum, entry) => sum + entry.cpuPercent, 0) * 10) / 10;

  const line = entries
    .map((entry) => `${entry.type}=${entry.cpuPercent}%/${entry.memoryMb}MB`)
    .join(' ');

  return { totalCpuPercent, line };
}

function sample() {
  try {
    const { totalCpuPercent, line } = summarise(app.getAppMetrics());

    if (totalCpuPercent >= HIGH_CPU_PERCENT) {
      logger.warn('perf: high CPU', `total=${totalCpuPercent}%`, line);
    } else {
      logger.info('perf:', `total=${totalCpuPercent}%`, line);
    }
  } catch (error) {
    logger.debug('perf: sample failed', error.message);
  }
}

function start() {
  if (timer) return;

  // First call to getAppMetrics establishes the CPU baseline; only the second
  // sample onward carries real percentages.
  try {
    app.getAppMetrics();
  } catch (_error) {
    // sampling is best-effort
  }

  timer = setInterval(sample, SAMPLE_INTERVAL_MS);
}

function stop() {
  clearInterval(timer);
  timer = null;
}

module.exports = { SAMPLE_INTERVAL_MS, HIGH_CPU_PERCENT, summarise, start, stop };
