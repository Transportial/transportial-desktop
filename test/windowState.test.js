import { describe, expect, it } from 'vitest';

import { createRequire } from 'node:module';

// The shell is CommonJS. Loading it with `require` (not an ESM import) keeps
// the tests in the same module registry the modules use for each other —
// otherwise a test and the code under test end up with separate copies of the
// settings store.
const require = createRequire(import.meta.url);
const windowState = require('../src/windows/windowState.js');

const { MINIMUM_WIDTH, MINIMUM_HEIGHT, isVisibleOnSomeDisplay, resolveBounds } = windowState;

const laptop = { workArea: { x: 0, y: 0, width: 1680, height: 1050 } };
const externalToTheLeft = { workArea: { x: -1920, y: 0, width: 1920, height: 1080 } };

describe('isVisibleOnSomeDisplay', () => {
  it('accepts a window sitting on the primary display', () => {
    expect(isVisibleOnSomeDisplay({ x: 100, y: 100, width: 1200, height: 800 }, [laptop])).toBe(true);
  });

  it('accepts a window on a secondary display with negative coordinates', () => {
    expect(
      isVisibleOnSomeDisplay({ x: -1800, y: 40, width: 1200, height: 800 }, [
        laptop,
        externalToTheLeft,
      ])
    ).toBe(true);
  });

  it('rejects a window stranded on a monitor that is no longer attached', () => {
    expect(isVisibleOnSomeDisplay({ x: -1800, y: 40, width: 1200, height: 800 }, [laptop])).toBe(
      false
    );
  });

  it('rejects a window only barely overlapping, which is undraggable in practice', () => {
    expect(isVisibleOnSomeDisplay({ x: 1660, y: 500, width: 1200, height: 800 }, [laptop])).toBe(
      false
    );
  });

  it('rejects unusable input', () => {
    expect(isVisibleOnSomeDisplay(undefined, [laptop])).toBe(false);
    expect(isVisibleOnSomeDisplay({ x: 0, y: 0, width: 100, height: 100 }, [])).toBe(false);
  });
});

describe('resolveBounds', () => {
  it('restores saved geometry when the display is still there', () => {
    const bounds = resolveBounds({ x: 120, y: 80, width: 1500, height: 900 }, [laptop]);
    expect(bounds).toEqual({ x: 120, y: 80, width: 1500, height: 900 });
  });

  it('drops the position but keeps the size when the display is gone', () => {
    const bounds = resolveBounds({ x: -1800, y: 40, width: 1500, height: 900 }, [laptop]);
    expect(bounds).toEqual({ width: 1500, height: 900 });
  });

  it('enforces a workable minimum for the planboard', () => {
    const bounds = resolveBounds({ x: 0, y: 0, width: 300, height: 200 }, [laptop]);
    expect(bounds.width).toBe(MINIMUM_WIDTH);
    expect(bounds.height).toBe(MINIMUM_HEIGHT);
  });

  it('falls back to the defaults with no stored state', () => {
    expect(resolveBounds(undefined, [laptop])).toEqual({
      width: windowState.DEFAULT_BOUNDS.width,
      height: windowState.DEFAULT_BOUNDS.height,
    });
  });
});
