export interface KeptCommit {
  readonly message: string;
  readonly excludedFiles: ReadonlySet<string>;
  readonly selectionBranch: string | null;
  readonly createdBranch: string | undefined;
}

const STORAGE_KEY = "t3code:kept-commits";

type Stored = Omit<KeptCommit, "excludedFiles"> & { readonly excludedFiles: readonly string[] };

function readStored(): ReadonlyArray<readonly [string, KeptCommit]> {
  try {
    const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "[]") as [string, Stored][];
    return stored.map(([folder, commit]) => [
      folder,
      { ...commit, excludedFiles: new Set(commit.excludedFiles) },
    ]);
  } catch {
    return [];
  }
}

/**
 * Messages and left-out files of commits that are still to come, by folder. This tab's session
 * storage holds them too: after a reload, the quick action would commit and push those files.
 */
export class KeptCommits extends Map<string, KeptCommit> {
  constructor() {
    super();
    for (const [folder, commit] of readStored()) super.set(folder, commit);
  }

  override set(folder: string, commit: KeptCommit) {
    super.set(folder, commit);
    this.#store();
    return this;
  }

  override delete(folder: string) {
    const existed = super.delete(folder);
    if (existed) this.#store();
    return existed;
  }

  #store() {
    try {
      const stored = Array.from(this, ([folder, commit]) => [
        folder,
        { ...commit, excludedFiles: [...commit.excludedFiles] },
      ]);
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    } catch {
      // Storage is full or blocked: they last until the page is reloaded.
    }
  }
}
