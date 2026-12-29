import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import {
  claimPendingAttachments,
  releaseClaimedAttachments,
} from "../orchestration-v2/AttachmentClaims.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as AssetSigner from "./AssetSigner.ts";
import {
  ATTACHMENT_UPLOAD_ROUTE_PREFIX,
  deletePendingAttachment,
  issueAttachmentUploadUrl,
  storeAttachmentUpload,
  validateAttachmentUploadToken,
} from "./AttachmentUpload.ts";

const layerTest = AssetSigner.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "read-only-uploads-" })),
  Layer.provideMerge(
    DocumentText.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "an upload and the thread's copy cannot be written over, and can be deleted",
  () =>
    Effect.gen(function* () {
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = { name: "clip.mp4", mimeType: "video/mp4", sizeBytes: 6 };
      const issued = yield* issueAttachmentUploadUrl({ type: "file", ...file });
      const claims = yield* validateAttachmentUploadToken(
        issued.relativeUrl.slice(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`.length),
      );
      if (!claims) throw new Error("Expected upload claims");
      const bytes = Uint8Array.of(1, 2, 3, 4, 5, 6);
      expect(yield* storeAttachmentUpload(claims, bytes)).toEqual({ ok: true });
      // The same upload again, as after a lost answer.
      expect(yield* storeAttachmentUpload(claims, bytes)).toEqual({ ok: true });
      const { claimedPaths } = yield* claimPendingAttachments({
        threadId: "video-thread",
        attachments: [{ type: "file", id: ChatAttachmentId.make(issued.attachmentId), ...file }],
      });
      const stored = [path.join(attachmentsDir, `${issued.attachmentId}.mp4`), ...claimedPaths];
      expect(stored).toHaveLength(2);
      const other = path.join(attachmentsDir, "other");
      yield* fs.writeFileString(other, "other");
      for (const target of stored) {
        expect((yield* fs.stat(target)).mode & 0o777).toBe(0o444);
        for (const write of [fs.writeFileString(target, "agent"), fs.copyFile(other, target)]) {
          expect((yield* Effect.flip(write)).reason._tag).toBe("PermissionDenied");
        }
        expect(Uint8Array.from(yield* fs.readFile(target))).toEqual(bytes);
      }
      yield* fs.remove(other);
      yield* deletePendingAttachment(issued.attachmentId);
      yield* releaseClaimedAttachments(claimedPaths);
      expect(yield* fs.readDirectory(attachmentsDir)).toEqual([]);
    }).pipe(Effect.provide(layerTest)),
);
