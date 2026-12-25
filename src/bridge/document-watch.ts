// Which font project an Illustrator document belongs to, and when the active document changes.

export interface GlyphFileOwner {
  root: string;
  /** Folder name under artboards/, which is the master's name made safe for a file name. */
  master: string;
}

/** Set files live in <project>/artboards/<master>/<set>.ai; anything else belongs to no project. */
export function ownerOfFile(path: string): GlyphFileOwner | null {
  const match = /^(.+)[\\/]artboards[\\/]([^\\/]+)[\\/][^\\/]+\.ai$/i.exec(path);
  return match ? { root: match[1]!, master: match[2]! } : null;
}

/** Windows treats slashes and letter case alike, so two spellings of a folder must compare equal. */
export function samePath(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const plain = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return plain(a) === plain(b);
}

let ownChanges = 0;

/** The panel opens and closes glyph files itself; those switches are not the user's. */
export function noteOwnDocumentChange(): void {
  ownChanges++;
}

/** Says when the user has brought a different document to the front. */
export class DocumentTracker {
  private last: string | null = null;
  private seenOwn = 0;

  see(id: string): boolean {
    const changed = this.last !== null && id !== this.last && this.seenOwn === ownChanges;
    this.last = id;
    this.seenOwn = ownChanges;
    return changed;
  }
}

interface CepEvents {
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

/** Calls back whenever another document comes to the front. Does nothing outside Illustrator. */
export function onDocumentActivate(listener: () => void): () => void {
  const cep = (globalThis as unknown as { __adobe_cep__?: CepEvents }).__adobe_cep__;
  cep?.addEventListener?.('documentAfterActivate', listener);
  return () => cep?.removeEventListener?.('documentAfterActivate', listener);
}
