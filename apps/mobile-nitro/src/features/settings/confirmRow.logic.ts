/** What the second tap confirms: the text that is shown, and what it runs. */
export interface RowQuestion {
  readonly confirmTitle: string;
  readonly onConfirm: () => void;
}

/** A row that knows its question, or one that must ask for it on the first tap. */
export type RowAction = RowQuestion | { readonly ask: () => Promise<RowQuestion> };

export type ConfirmRowState = "idle" | "waiting" | RowQuestion;

/**
 * The taps of a `ConfirmRow`. The second tap runs the question that was shown, whatever the row
 * has become since, and only once that question has been drawn.
 */
export function makeConfirmRow(show: (state: ConfirmRowState) => void) {
  let state: ConfirmRowState = "idle";
  let isDrawn = false;
  const become = (next: ConfirmRowState) => {
    state = next;
    isDrawn = false;
    show(next);
  };
  // Each wait has its own number: an answer to one that was given up finds another.
  let waits = 0;
  const cancel = () => {
    waits += 1;
    if (state !== "idle") become("idle");
  };
  return {
    tap: (action: RowAction) => {
      if (state === "waiting") return;
      if (state !== "idle") {
        if (!isDrawn) return;
        const { onConfirm } = state;
        cancel();
        onConfirm();
        return;
      }
      if (!("ask" in action)) {
        become(action);
        return;
      }
      waits += 1;
      const wait = waits;
      become("waiting");
      const answer = (next: ConfirmRowState) => {
        if (wait === waits) become(next);
      };
      void action.ask().then(answer, (error: unknown) => {
        answer("idle");
        throw error;
      });
    },
    /** The frame with the question is on the screen. */
    drawn: () => {
      isDrawn = true;
    },
    /** Cancel was tapped, or the row was disabled or left. */
    cancel,
  };
}
