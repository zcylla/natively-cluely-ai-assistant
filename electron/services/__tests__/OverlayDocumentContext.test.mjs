import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { OverlayDocumentContext } = require('../../../dist-electron/electron/services/OverlayDocumentContext.js');
const { prepareDirectAssistPrompt } = require('../../../dist-electron/electron/direct-assist/index.js');

function fixture(filePath, content = `Evidence from ${filePath}`) {
  return { filePath, fileName: filePath.split('/').at(-1), extension: '.pdf', content, binarySha256: filePath, pageCount: 1 };
}

test('PDF text reaches typed and screenshot prompts, shared by settings and the overlay', async () => {
  const context = new OverlayDocumentContext(async filePath => fixture(filePath));
  const documents = await context.add(['/tmp/project.pdf']);
  assert.equal(documents[0].fileName, 'project.pdf');
  assert.equal('content' in documents[0], false);
  for (const source of ['typed', 'screenshot']) {
    const prompt = prepareDirectAssistPrompt({
      requestId: `pdf-${source}`, source,
      selection: { provider: 'codex-cli', model: 'gpt-5.5' },
      currentRequest: 'Explain the project.',
      referenceFiles: context.referenceFiles(),
    });
    assert.ok(prompt.userPrompt.includes('Evidence from /tmp/project.pdf'));
  }
  context.remove(documents[0].id);
  assert.deepEqual(context.referenceFiles(), []);
});

test('duplicate documents are kept once and removal releases their context', async () => {
  const context = new OverlayDocumentContext(async filePath => fixture(filePath));
  await context.add(['/tmp/project.pdf']);
  await context.add(['/tmp/project.pdf']);
  assert.equal(context.list().length, 1);
  context.remove('/tmp/project.pdf');
  assert.deepEqual(context.list(), []);
});

test('large extracted text keeps its original size for context truncation notices', async () => {
  const context = new OverlayDocumentContext(async filePath => fixture(filePath, 'x'.repeat(250_000)));
  await context.add(['/tmp/project.pdf']);
  const [reference] = context.referenceFiles();
  assert.equal(reference.content.length, 200_000);
  assert.equal(reference.totalChars, 250_000);
});

test('unreadable and non-PDF documents do not replace existing context', async () => {
  const context = new OverlayDocumentContext(async filePath => fixture(filePath, filePath.includes('blank') ? '' : 'Readable text'));
  await context.add(['/tmp/project.pdf']);
  await assert.rejects(context.add(['/tmp/second.pdf', '/tmp/blank.pdf']), /no readable text/);
  await assert.rejects(context.add(['/tmp/private.txt']), /PDF files/);
  assert.equal(context.list().length, 1);
});

test('document count is bounded without discarding earlier attachments', async () => {
  const context = new OverlayDocumentContext(async filePath => fixture(filePath));
  await context.add(Array.from({ length: 10 }, (_, i) => `/tmp/${i}.pdf`));
  await assert.rejects(context.add(['/tmp/overflow.pdf']), /more than 10/);
  assert.equal(context.list().length, 10);
});

test('saved PDFs are restored after restarting and removal stays removed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-reference-pdfs-'));
  const storage = path.join(dir, 'reference-pdfs.json');
  const extract = async filePath => fixture(filePath);
  try {
    const first = new OverlayDocumentContext(extract, storage);
    await first.add(['/tmp/project.pdf']);
    const restarted = new OverlayDocumentContext(extract, storage);
    assert.deepEqual(restarted.referenceFiles(), first.referenceFiles());
    assert.equal(restarted.list()[0].fileName, 'project.pdf');
    restarted.remove('/tmp/project.pdf');
    assert.deepEqual(new OverlayDocumentContext(extract, storage).referenceFiles(), []);
    if (process.platform !== 'win32') assert.equal(fs.statSync(storage).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an unreadable saved context is reported and never overwritten', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-reference-pdfs-'));
  const storage = path.join(dir, 'reference-pdfs.json');
  try {
    fs.writeFileSync(storage, 'broken JSON');
    const context = new OverlayDocumentContext(async filePath => fixture(filePath), storage);
    assert.match(context.loadError, /could not be read/);
    await assert.rejects(context.add(['/tmp/project.pdf']), /could not be read/);
    assert.throws(() => context.remove('anything'), /could not be read/);
    assert.equal(fs.readFileSync(storage, 'utf8'), 'broken JSON');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
