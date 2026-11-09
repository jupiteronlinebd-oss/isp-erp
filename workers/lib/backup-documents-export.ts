import { exportLargeCustomerDocument, type ChunkedDocumentReceipt } from "./backup-large-documents";

/**
 * Read-only, cursor-based customer document inventory. Every object is copied
 * through authenticated encrypted chunks, including empty and large objects.
 * A caller must persist receipts and cursor transactionally before advancing.
 */
export type DocumentExportPage = {
  documents: ChunkedDocumentReceipt[];
  nextCursor: string | null;
  listedCount: number;
};

export async function exportCustomerDocumentPage(
  documents: R2Bucket,
  backups: R2Bucket,
  secret: string,
  runId: string,
  cursor?: string,
  limit = 20,
): Promise<DocumentExportPage> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId)) throw new Error("Invalid backup run identifier");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid page limit");
  const page = await documents.list({ limit, ...(cursor ? { cursor } : {}) });
  const receipts: ChunkedDocumentReceipt[] = [];
  for (const entry of page.objects) {
    const result = await exportLargeCustomerDocument(documents, backups, secret, runId, entry.key);
    if (result.sourceEtag !== entry.etag || result.sourceSize !== entry.size) {
      throw new Error("Customer document changed between listing and encrypted export");
    }
    receipts.push(result);
  }
  if (page.truncated && !page.cursor) throw new Error("R2 listing truncated without continuation cursor");
  return {
    documents: receipts,
    nextCursor: page.truncated ? page.cursor : null,
    listedCount: page.objects.length,
  };
}
