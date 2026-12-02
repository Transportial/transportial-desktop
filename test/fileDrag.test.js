import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);

const { app } = require('electron');
const fileDrag = require('../src/features/fileDrag.js');

const { MAXIMUM_STAGED_BYTES, safeFileName } = fileDrag;

const pdfBytes = () => new TextEncoder().encode('%PDF-1.7 cmr');

describe('safeFileName', () => {
  it('keeps an ordinary attachment name as it is', () => {
    expect(safeFileName('CMR 4821.pdf')).toBe('CMR 4821.pdf');
  });

  it('cannot climb out of its folder', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('..\\..\\Windows\\win.ini')).toBe('win.ini');
  });

  it('replaces characters Windows refuses', () => {
    expect(safeFileName('invoice: 12/3?.pdf')).toBe('3_.pdf');
    expect(safeFileName('a<b>c|d*.pdf')).toBe('a_b_c_d_.pdf');
  });

  it('falls back when nothing usable is left', () => {
    expect(safeFileName('')).toBe('document');
    expect(safeFileName(undefined)).toBe('document');
    expect(safeFileName('...')).toBe('document');
  });

  it('shortens very long names but keeps the extension', () => {
    const name = safeFileName(`${'x'.repeat(300)}.pdf`);
    expect(name.length).toBeLessThanOrEqual(120);
    expect(name.endsWith('.pdf')).toBe(true);
  });
});

describe('staging and dragging', () => {
  let temp;
  const originalGetPath = app.getPath;

  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'transportial-drag-test-'));
    app.getPath = () => temp;
  });

  afterEach(() => {
    fileDrag.clearStaged();
    app.getPath = originalGetPath;
    fs.rmSync(temp, { recursive: true, force: true });
  });

  it('writes the document under its own name and drags that file', async () => {
    const { token } = await fileDrag.stage({ fileName: 'CMR 4821.pdf', bytes: pdfBytes() });
    const webContents = { startDrag: vi.fn() };

    expect(fileDrag.startDrag(webContents, token)).toBe(true);

    const { file, icon } = webContents.startDrag.mock.calls[0][0];
    expect(path.basename(file)).toBe('CMR 4821.pdf');
    expect(file.startsWith(fileDrag.dragDirectory())).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe('%PDF-1.7 cmr');
    // macOS refuses a drag without an icon.
    expect(icon.isEmpty()).toBe(false);
  });

  it('accepts a plain ArrayBuffer as IPC delivers it', async () => {
    const result = await fileDrag.stage({ fileName: 'pod.pdf', bytes: pdfBytes().buffer });
    expect(result.token).toEqual(expect.any(String));
  });

  it('keeps two documents with the same name apart', async () => {
    const first = await fileDrag.stage({ fileName: 'cmr.pdf', bytes: pdfBytes() });
    const second = await fileDrag.stage({ fileName: 'cmr.pdf', bytes: new TextEncoder().encode('other') });
    const webContents = { startDrag: vi.fn() };

    fileDrag.startDrag(webContents, first.token);
    fileDrag.startDrag(webContents, second.token);

    const [a, b] = webContents.startDrag.mock.calls.map(([options]) => options.file);
    expect(a).not.toBe(b);
    expect(fs.readFileSync(a, 'utf8')).toBe('%PDF-1.7 cmr');
  });

  it('refuses anything that is not file bytes', async () => {
    expect(await fileDrag.stage({ fileName: 'a.pdf', bytes: 'not bytes' })).toEqual({ error: 'invalid-bytes' });
    expect(await fileDrag.stage({ fileName: 'a.pdf', bytes: new Uint8Array(0) })).toEqual({ error: 'empty-file' });
    expect(await fileDrag.stage({ fileName: 'a.pdf' })).toEqual({ error: 'invalid-bytes' });
  });

  it('refuses a file over the size cap', async () => {
    const tooLarge = new ArrayBuffer(MAXIMUM_STAGED_BYTES + 1);
    expect(await fileDrag.stage({ fileName: 'big.pdf', bytes: tooLarge })).toEqual({ error: 'file-too-large' });
  });

  it('only drags files it handed out a token for', () => {
    const webContents = { startDrag: vi.fn() };

    expect(fileDrag.startDrag(webContents, 'made-up-token')).toBe(false);
    expect(fileDrag.startDrag(webContents, { path: '/etc/passwd' })).toBe(false);
    expect(fileDrag.startDrag(webContents, '/etc/passwd')).toBe(false);
    expect(webContents.startDrag).not.toHaveBeenCalled();
  });

  it('gives up quietly on a download the user has since deleted', async () => {
    const saved = path.join(temp, 'export.xlsx');
    fs.writeFileSync(saved, 'data');
    const token = await fileDrag.register(saved);
    fs.rmSync(saved);

    const webContents = { startDrag: vi.fn() };
    expect(fileDrag.startDrag(webContents, token)).toBe(false);
    expect(webContents.startDrag).not.toHaveBeenCalled();
  });

  it('forgets staged files from a previous run', async () => {
    const { token } = await fileDrag.stage({ fileName: 'cmr.pdf', bytes: pdfBytes() });

    fileDrag.clearStaged();

    expect(fs.existsSync(fileDrag.dragDirectory())).toBe(false);
    expect(fileDrag.startDrag({ startDrag: vi.fn() }, token)).toBe(false);
  });
});
