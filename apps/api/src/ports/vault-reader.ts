export interface TopicFolder {
  readonly slug: string;
  readonly title: string;
  /** The collection this one sits in (one level only, ADR 0028). */
  readonly parent?: string;
  readonly description?: string;
  /** topic.yaml's `domain` (e.g. `esoterismo`): what kb files the collection under. */
  readonly domain?: string;
  /**
   * Created on the screen with no folder in the vault yet (ADR 0028): nothing of the app
   * is published there (KBC-100 AC-12).
   */
  readonly screenOnly?: true;
}

/** Read-only access to a kb vault; every path is confined to its topic folder. */
export interface VaultReaderPort {
  listTopics(): Promise<readonly TopicFolder[]>;
  /** Topic-relative paths of the markdown documents kb-chat serves. */
  listDocuments(topic: string): Promise<readonly string[]>;
  /** File text, or null when the document does not exist inside the topic. */
  readDocument(topic: string, id: string): Promise<string | null>;
  /**
   * The collection map's `map/status.json` (KBC-142 FR-3, ADR 0039), or null when the topic
   * has no map. Optional: a vault without the collection map has nothing to read.
   */
  readMapStatus?(topic: string): Promise<string | null>;
  /**
   * A JSON file of the collection map, relative to `<topic>/map/` (`tree.json`,
   * `dossiers/<node>.json`, `sections/<doc id>.json`), for study mode (KBC-200, ADR 0039,
   * read only). Null when it is not there or would leave `map/`.
   */
  readMapFile?(topic: string, path: string): Promise<string | null>;
  /**
   * A kept original (KBC-148): `<topic>/raw/_originals/<sha256>.<extension>`, or null when it
   * is not there. Optional: a reader without originals serves none.
   */
  findOriginal?(
    topic: string,
    original: { readonly sha256: string; readonly extension: string },
  ): Promise<OriginalFile | null>;
}

/** A kept original on disk, as the route streams it. */
export interface OriginalFile {
  readonly path: string;
  readonly size: number;
}
