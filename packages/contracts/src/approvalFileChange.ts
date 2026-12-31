import * as Schema from "effect/Schema";

import { NonNegativeInt } from "./baseSchemas.ts";

/** What a file change approval would write, its lines marked as in a diff. Sent while it waits. */
export const ProviderApprovalFileChange = Schema.Struct({
  /** Empty when no line can be shown. */
  text: Schema.String,
  /** Why the card shows no line, or that the agent sent these before it asked. */
  note: Schema.optional(Schema.Literals(["unshown", "too-long", "earlier"])),
  /** The real places of files outside the thread's folders. The last entry may count the rest. */
  outside: Schema.optional(Schema.Array(Schema.String)),
  /** Set when a file is given the name of another one, whose text goes. */
  replaces: Schema.optional(Schema.Boolean),
  /**
   * How the file on the disk differs from the one the agent describes: not the same text, more
   * than it names, or not compared.
   */
  disk: Schema.optional(Schema.Literals(["differs", "more", "unread"])),
  /**
   * Set when `text` is only the beginning: UTF-16 units left out, and the end after them. `writes`
   * when a file written whole is among what is left out.
   */
  cut: Schema.optional(
    Schema.Struct({
      hidden: NonNegativeInt,
      end: Schema.String,
      writes: Schema.optional(Schema.Boolean),
    }),
  ),
});
export type ProviderApprovalFileChange = typeof ProviderApprovalFileChange.Type;
