import { client } from '@/client/client.gen';
import { encodeStateAsUpdate, type Doc } from 'yjs';

export async function saveDocumentState(documentId: string, document: Doc) {
  const bytes = Uint8Array.from(encodeStateAsUpdate(document));
  await client.put({
    url: '/api/documents/{id}/state',
    path: { id: documentId },
    headers: { 'Content-Type': 'application/octet-stream' },
    body: new Blob([bytes], { type: 'application/octet-stream' }),
    bodySerializer: null,
    throwOnError: true,
  });
}
