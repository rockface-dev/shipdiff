import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { use } from "react";

import { dispatchCommandPalette } from "../commandPaletteStore";
import { CommandPaletteThreadQueryContext } from "./CommandPaletteThreadItems";
import { InlineButton } from "./ui/button";

/** Search leaves archived threads out; this says so where nothing was found, and leads to them. */
export function CommandPaletteArchiveLink() {
  const gt = useGT();
  const navigate = useNavigate();
  // Empty wherever threads are not searched, such as while adding a project or choosing a folder.
  if (use(CommandPaletteThreadQueryContext).trim() === "") return null;
  return (
    <div className="mt-2">
      <InlineButton
        onClick={() => {
          dispatchCommandPalette({ _tag: "SetOpen", open: false });
          // Settings keep the scope of the address, which would hide threads of other projects.
          void navigate({
            to: "/settings/archived",
            search: { project: undefined, machine: undefined, checkout: undefined },
          });
        }}
      >
        {gt`Search archived threads`}
      </InlineButton>
    </div>
  );
}
