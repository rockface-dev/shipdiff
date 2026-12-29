import { createStore, useStore } from "zustand";

const NO_HIGHLIGHT = {
  highlightedItemId: null as string | null,
  highlightedSearchKey: null as string | null,
};

/**
 * The suggestion the user moved to and the search it belongs to. Kept outside React state so
 * moving it renders two rows, not the composer.
 */
export function createComposerMenuHighlight() {
  const store = createStore(() => NO_HIGHLIGHT);
  return { ...store, clear: () => store.setState(NO_HIGHLIGHT) };
}

export type ComposerMenuHighlight = ReturnType<typeof createComposerMenuHighlight>;

export function resolveComposerMenuActiveItemId(input: {
  items: ReadonlyArray<{ id: string }>;
  highlightedItemId: string | null;
  currentSearchKey: string | null;
  highlightedSearchKey: string | null;
  /** False when the first row is shown but must not be taken for what was typed. */
  marksFirst?: boolean | undefined;
}): string | null {
  if (input.items.length === 0) {
    return null;
  }

  if (
    input.currentSearchKey === input.highlightedSearchKey &&
    input.highlightedItemId &&
    input.items.some((item) => item.id === input.highlightedItemId)
  ) {
    return input.highlightedItemId;
  }

  return input.marksFirst === false ? null : (input.items[0]?.id ?? null);
}

export function useComposerMenuActiveItemId(
  highlight: ComposerMenuHighlight,
  items: ReadonlyArray<{ id: string }>,
  currentSearchKey: string | null,
  marksFirst?: boolean,
) {
  return useStore(highlight, (state) =>
    resolveComposerMenuActiveItemId({ items, currentSearchKey, marksFirst, ...state }),
  );
}
