export interface OverlayDocument {
  id: string;
  fileName: string;
  characters: number;
  pageCount?: number;
}

export interface OverlayDocumentsResult {
  success: boolean;
  documents: OverlayDocument[];
  error?: string;
}
