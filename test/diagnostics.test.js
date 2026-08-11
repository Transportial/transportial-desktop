import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

const diagnostics = require('../src/features/diagnostics.js');

/**
 * The log line is the product here: a desktop.log from a slow machine has to
 * say which process the CPU is going to without anyone being able to attach a
 * profiler.
 */

describe('diagnostics.summarise', () => {
  it('turns app metrics into one line naming each process', () => {
    const { totalCpuPercent, line } = diagnostics.summarise([
      { type: 'Browser', cpu: { percentCPUUsage: 2.34 }, memory: { workingSetSize: 150 * 1024 } },
      { type: 'Tab', cpu: { percentCPUUsage: 87.5 }, memory: { workingSetSize: 900 * 1024 } },
      { type: 'GPU', cpu: { percentCPUUsage: 5 }, memory: { workingSetSize: 200 * 1024 } },
    ]);

    expect(totalCpuPercent).toBe(94.8);
    expect(line).toBe('Browser=2.3%/150MB Tab=87.5%/900MB GPU=5%/200MB');
  });

  it('survives missing fields rather than losing the sample', () => {
    const { totalCpuPercent, line } = diagnostics.summarise([{}, { type: 'Tab' }]);

    expect(totalCpuPercent).toBe(0);
    expect(line).toBe('Unknown=0%/0MB Tab=0%/0MB');
  });

  it('handles a non-array without throwing', () => {
    expect(diagnostics.summarise(undefined)).toEqual({ totalCpuPercent: 0, line: '' });
  });
});
