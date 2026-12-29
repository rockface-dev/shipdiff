import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import { useMcpServerDialog } from "./McpServerDialog";

function Servers() {
  const servers = useMcpServerDialog({ environmentId: EnvironmentId.make("test") });
  return (
    <>
      <button type="button" onClick={servers.add}>
        Open
      </button>
      {servers.dialog}
    </>
  );
}

it("keeps a new server's form over Escape until Cancel", async () => {
  await using screen = await render(
    <AppAtomRegistryProvider>
      <Servers />
    </AppAtomRegistryProvider>,
  );
  const open = () => screen.getByRole("button", { name: "Open" }).click();
  const name = page.getByRole("textbox", { name: "Name" });
  const command = page.getByRole("textbox", { name: "Command" });
  await open();
  await name.fill("docs");
  await command.fill("npx docs-server");
  await userEvent.keyboard("{Escape}");
  await expect.element(name).not.toBeInTheDocument();

  await open();
  await expect.element(name).toHaveValue("docs");
  await expect.element(command).toHaveValue("npx docs-server");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect.element(name).not.toBeInTheDocument();
  await open();
  await expect.element(name).toHaveValue("");
});
