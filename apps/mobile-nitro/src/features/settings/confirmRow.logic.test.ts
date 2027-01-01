import { expect, it, vi } from "vite-plus/test";

import { type ConfirmRowState, makeConfirmRow, type RowQuestion } from "./confirmRow.logic.ts";

/** A row whose question comes from a server; `answer` gives the answers in the order asked. */
function makeRow() {
  const shown: ConfirmRowState[] = [];
  const answers: Array<PromiseWithResolvers<RowQuestion>> = [];
  const ask = vi.fn(() => {
    const answer = Promise.withResolvers<RowQuestion>();
    answers.push(answer);
    return answer.promise;
  });
  const row = makeConfirmRow((state) => shown.push(state));
  return {
    row,
    ask,
    tap: () => row.tap({ ask }),
    answer: async (index: number, question: RowQuestion) => {
      answers[index]!.resolve(question);
      await answers[index]!.promise;
    },
    state: () => shown.at(-1) ?? "idle",
  };
}

const makeQuestion = (confirmTitle = "Remove it?") => ({ confirmTitle, onConfirm: vi.fn() });

it("asks once, and no tap made while it waits confirms", async () => {
  const { row, ask, tap, answer, state } = makeRow();
  const question = makeQuestion();
  tap();
  expect(state()).toBe("waiting");
  tap();
  await answer(0, question);
  expect(ask).toHaveBeenCalledOnce();
  expect(state()).toBe(question);
  expect(question.onConfirm).not.toHaveBeenCalled();

  row.drawn();
  tap();
  expect(question.onConfirm).toHaveBeenCalledOnce();
  expect(state()).toBe("idle");
  tap();
  expect(question.onConfirm).toHaveBeenCalledOnce();
});

it("takes no confirming tap before the question is drawn, also the second time", async () => {
  const { row, tap, answer, state } = makeRow();
  for (const index of [0, 1]) {
    const question = makeQuestion();
    tap();
    await answer(index, question);
    tap();
    expect(question.onConfirm).not.toHaveBeenCalled();
    expect(state()).toBe(question);
    row.drawn();
    row.cancel();
  }
});

it("does nothing with an answer that comes after Cancel, even when asked again", async () => {
  const { row, tap, answer, state } = makeRow();
  tap();
  row.cancel();
  await answer(0, makeQuestion("the first"));
  expect(state()).toBe("idle");

  tap();
  row.cancel();
  tap();
  await answer(1, makeQuestion("given up"));
  expect(state()).toBe("waiting");
  const last = makeQuestion("the last");
  await answer(2, last);
  expect(state()).toBe(last);
});

it("removes the checkouts the question was made from, not one that joined since", async () => {
  const removed: string[][] = [];
  const { row, answer, tap } = makeRow();
  const removalOf = (checkouts: string[]): RowQuestion => ({
    confirmTitle: `Remove ${checkouts.join(" and ")}?`,
    onConfirm: () => removed.push(checkouts),
  });
  tap();
  await answer(0, removalOf(["laptop"]));
  row.drawn();
  // The row is drawn anew with what is there now, and hands that to the tap.
  row.tap(removalOf(["laptop", "server"]));
  expect(removed).toEqual([["laptop"]]);
});
