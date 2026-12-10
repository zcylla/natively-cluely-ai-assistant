import { useEffect, useState } from 'react';
import { Paperclip, X } from 'lucide-react';
import type { OverlayDocument, OverlayDocumentsResult } from '../types/overlayDocuments';

export function OverlayDocuments() {
  const [documents, setDocuments] = useState<OverlayDocument[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    window.electronAPI.getOverlayDocuments().then(result => {
      setDocuments(result.documents);
      if (!result.success) setError(result.error || 'Could not load PDF context.');
    }).catch(() => {
      setError('Could not load PDF attachments.');
    });
  }, []);

  const update = async (operation: () => Promise<OverlayDocumentsResult>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await operation();
      setDocuments(result.documents);
      if (!result.success) setError(result.error || 'Could not update PDF attachments.');
    } catch {
      setError('Could not update PDF attachments.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-2 text-xs overlay-text-secondary">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void update(() => window.electronAPI.attachOverlayDocuments())}
          className="flex items-center gap-1.5 rounded-lg border border-border-subtle px-2 py-1.5 hover:bg-white/5 disabled:opacity-50"
          title="Attach PDFs as context for questions and screenshots"
        >
          <Paperclip size={14} />
          {busy ? 'Reading PDFs…' : 'Add PDFs'}
        </button>
        {documents.map(document => (
          <span key={document.id} className="inline-flex max-w-full items-center gap-1 rounded-lg border border-border-subtle px-2 py-1" title={`${document.fileName} · ${document.characters.toLocaleString()} characters`}>
            <span className="max-w-44 truncate">{document.fileName}</span>
            <button type="button" disabled={busy} aria-label={`Remove ${document.fileName}`} className="p-1 disabled:opacity-50" onClick={() => void update(() => window.electronAPI.removeOverlayDocument(document.id))}>
              <X size={12} />
            </button>
          </span>
        ))}
      </div>
      {documents.length > 0 && <p className="mt-2 text-[11px] opacity-70">Saved locally and included automatically until removed, including after restarting Natively.</p>}
      {error && <p role="alert" className="mt-1 text-red-400">{error}</p>}
    </div>
  );
}
