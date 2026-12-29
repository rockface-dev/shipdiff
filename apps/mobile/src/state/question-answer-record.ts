import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { questionAttachmentDraftKey } from "./question-attachments";

const ANSWER_KEY_END = ".answer";

const decodeRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      requestKey: Schema.String,
      questionId: Schema.String,
      customAnswer: Schema.optionalKey(Schema.String),
      selectedOptionValues: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
);

export type QuestionAnswers = Record<string, Record<string, PendingUserInputDraftAnswer>>;

/**
 * An answer has a draft of its own beside its attachments' draft: that one is cleared when an
 * option replaces the attachments, and its text holds their chips. `requestKey` is a `userInputDraftKey`.
 */
export function questionAnswerDraftKey(
  requestKey: string,
  questionId: string,
  early: boolean,
): string {
  const [environmentId, threadId, requestId] = JSON.parse(requestKey) as [
    EnvironmentId,
    ThreadId,
    string,
  ];
  const key = questionAttachmentDraftKey(environmentId, threadId, requestId, questionId);
  return `${key}${early ? ".early" : ""}${ANSWER_KEY_END}`;
}

export function isQuestionAnswerDraftKey(key: string): boolean {
  return key.includes(":question-") && key.endsWith(ANSWER_KEY_END);
}

export function writeQuestionAnswer(
  requestKey: string,
  questionId: string,
  { customAnswer, selectedOptionValues }: PendingUserInputDraftAnswer,
): string {
  return JSON.stringify({ requestKey, questionId, customAnswer, selectedOptionValues });
}

/** Signing in again merges drafts: a blank line between two records, which JSON never has inside. */
export function readQuestionAnswerRecords(text: string) {
  return text.split("\n\n").flatMap((json) => Option.toArray(decodeRecord(json)));
}

/** All words are kept, before any option: choosing one again moves them to the thread's draft. */
function joinAnswers(
  first: PendingUserInputDraftAnswer,
  last: PendingUserInputDraftAnswer,
): PendingUserInputDraftAnswer {
  const typed = new Set([first, last].map((answer) => answer.customAnswer?.trim() ?? ""));
  typed.delete("");
  if (typed.size > 0) return { customAnswer: [...typed].join(" ") };
  return last.selectedOptionValues?.length || !first.selectedOptionValues?.length ? last : first;
}

export function readQuestionAnswers(texts: ReadonlyArray<string>): QuestionAnswers {
  const answers: QuestionAnswers = {};
  for (const { requestKey, questionId, ...answer } of texts.flatMap(readQuestionAnswerRecords)) {
    const before = answers[requestKey]?.[questionId];
    answers[requestKey] = {
      ...answers[requestKey],
      [questionId]: before ? joinAnswers(before, answer) : answer,
    };
  }
  return answers;
}
