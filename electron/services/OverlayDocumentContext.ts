import fs from 'node:fs';
import path from 'node:path';
import { extractSafeDocumentText } from './SafeDocumentTextExtractor';
import type { OverlayDocument } from '../../src/types/overlayDocuments';

type StoredDocument = OverlayDocument & { content: string };

export class OverlayDocumentContext {
  private documents: StoredDocument[] = [];
  readonly loadError?: string;

  constructor(private readonly extract = extractSafeDocumentText, private readonly storagePath?: string) {
    if (!storagePath || !fs.existsSync(storagePath)) return;
    try {
      const data: unknown = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
      if (!Array.isArray(data) || data.length > 10 || !data.every(document =>
        document && typeof document.id === 'string' && typeof document.fileName === 'string'
        && typeof document.content === 'string' && document.content.length <= 200_000
        && Number.isSafeInteger(document.characters) && document.characters >= document.content.length)) {
        throw new Error('Invalid document context');
      }
      this.documents = data;
    } catch {
      this.loadError = 'Saved PDF context could not be read. Restore its backup before changing documents.';
    }
  }

  list(): OverlayDocument[] {
    return this.documents.map(({ content: _content, ...document }) => document);
  }

  private save(documents: StoredDocument[]): void {
    if (this.loadError) throw new Error(this.loadError);
    if (this.storagePath) {
      fs.mkdirSync(path.dirname(this.storagePath), { recursive: true });
      const temporary = `${this.storagePath}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(documents), { mode: 0o600 });
      fs.renameSync(temporary, this.storagePath);
    }
    this.documents = documents;
  }

  async add(paths: string[]): Promise<OverlayDocument[]> {
    if (this.loadError) throw new Error(this.loadError);
    if (!paths.length || paths.length > 10) throw new Error('Select up to 10 PDFs.');
    const parsed: StoredDocument[] = [];
    for (const filePath of paths) {
      if (!filePath.toLowerCase().endsWith('.pdf')) throw new Error('Please select PDF files.');
      const extracted = await this.extract(filePath);
      if (!extracted.content.trim()) {
        throw new Error(`${extracted.fileName} has no readable text. Scanned PDFs need OCR first.`);
      }
      parsed.push({
        id: extracted.binarySha256,
        fileName: extracted.fileName,
        characters: extracted.content.length,
        pageCount: extracted.pageCount,
        content: extracted.content.slice(0, 200_000),
      });
    }
    const merged = new Map(this.documents.map(document => [document.id, document]));
    for (const document of parsed) merged.set(document.id, document);
    if (merged.size > 10) throw new Error('Remove a PDF before attaching more than 10 documents.');
    this.save([...merged.values()]);
    return this.list();
  }

  remove(id: string): OverlayDocument[] {
    this.save(this.documents.filter(document => document.id !== id));
    return this.list();
  }

  referenceFiles(): { fileName: string; content: string; totalChars: number }[] {
    return this.documents.map(document => ({
      fileName: document.fileName,
      content: document.content,
      totalChars: document.characters,
    }));
  }
}
