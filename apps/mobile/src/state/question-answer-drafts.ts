import { onThreadRequestsResolved } from "@t3tools/client-runtime/state/thread-requests";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "./atom-registry";
import {
  isQuestionAnswerDraftKey,
  questionAnswerDraftKey,
  readQuestionAnswerRecords,
  readQuestionAnswers,
  writeQuestionAnswer,
  type QuestionAnswers,
} from "./question-answer-record";
import {
  composerDraftsAtom,
  composerDraftsLoadedAtom,
  schedulePersistComposerState,
  waitForComposerDraftsLoaded,
  type ComposerDraft,
} from "./use-composer-drafts";

const answerDraftsAtom = Atom.make((get): Readonly<Record<string, ComposerDraft>> =>
  Object.fromEntries(
    Object.entries(get(composerDraftsAtom)).filter(([key]) => isQuestionAnswerDraftKey(key)),
  ),
).pipe(
  // Typing in another composer must not render the question again.
  Atom.withEquality((a: Readonly<Record<string, ComposerDraft>>, b: typeof a) => {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
  }),
);

/**
 * Answers not sent yet. They live in the composer drafts and nowhere else, so they survive a
 * restart, and signing out or removing the computer takes them along.
 */
export const userInputDraftsByRequestKeyAtom = Atom.writable(
  (get) => readQuestionAnswers(Object.values(get(answerDraftsAtom)).map(({ text }) => text)),
  (context, next: QuestionAnswers) => {
    const current = context.get(composerDraftsAtom);
    // An answer given after a failed read has its own key, so a later read that works loses neither.
    const early = !context.get(composerDraftsLoadedAtom);
    const drafts = { ...current };
    for (const [key, { text }] of Object.entries(context.get(answerDraftsAtom))) {
      if (readQuestionAnswerRecords(text).length > 0) delete drafts[key];
    }
    for (const [requestKey, answers] of Object.entries(next)) {
      for (const [questionId, answer] of Object.entries(answers)) {
        const key = questionAnswerDraftKey(requestKey, questionId, early);
        const text = writeQuestionAnswer(requestKey, questionId, answer);
        const kept = current[key];
        drafts[key] = kept?.text === text ? kept : { text, attachments: [] };
      }
    }
    context.set(composerDraftsAtom, drafts);
    schedulePersistComposerState();
  },
);

/** Until then a question takes no answer. A failed read ends it too, or nothing could be answered. */
export const savedAnswersReadAtom = Atom.make((get): boolean => {
  if (get(composerDraftsLoadedAtom)) return true;
  void waitForComposerDraftsLoaded().catch(() => get.setSelf(true));
  return false;
}).pipe(Atom.keepAlive);

/** A question closed while the app was off can be announced before its saved answer is read. */
export function onQuestionsResolved(
  listener: Parameters<typeof onThreadRequestsResolved>[0],
): () => void {
  return onThreadRequestsResolved((event) => {
    const run = () => listener(event);
    if (appAtomRegistry.get(composerDraftsLoadedAtom)) run();
    else void waitForComposerDraftsLoaded().then(run, run);
  });
}
