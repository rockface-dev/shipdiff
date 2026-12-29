import { expect, it, vi } from "vite-plus/test";

import { toastManager } from "../ui/toast";
import { tellStoppedDelete } from "./bulkDelete";

it("tells only of a delete that was stopped half way", () => {
  using add = vi.spyOn(toastManager, "add").mockReturnValue("toast");
  const m = ((text: unknown) => text) as never;
  tellStoppedDelete(0, 3, m);
  tellStoppedDelete(3, 3, m);
  expect(add).not.toHaveBeenCalled();
  tellStoppedDelete(1, 3, m);
  expect(add).toHaveBeenCalledOnce();
});
