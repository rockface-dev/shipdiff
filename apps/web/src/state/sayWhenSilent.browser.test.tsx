import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { ToastProvider } from "../components/ui/toast";
import { useAtomCommand } from "./use-atom-command";

type Options = Parameters<typeof useAtomCommand>[1];

/** A screen that looks at no result: each press starts `times` commands that end in `cause`. */
function Screen(props: {
  readonly cause: Cause.Cause<Error>;
  readonly options: Options;
  readonly times?: number;
  readonly signal?: AbortSignal;
}) {
  const run = useAtomCommand(
    { label: "workflow cancel", run: () => Effect.failCause(props.cause) },
    props.options,
  );
  const press = () => {
    for (let index = 0; index < (props.times ?? 1); index += 1) {
      void run(null, { signal: props.signal });
    }
  };
  return <button onClick={press}>{props.times ?? 1}</button>;
}

const refused = Cause.fail(new Error("The disk is full."));
const offline = Cause.fail(
  new EnvironmentRpcUnavailableError({ environmentId: "mac", message: "Mac is not connected." }),
);

it("says once why a press failed, however many commands failed with it", async () => {
  await using screen = await render(
    <ToastProvider timeout={0}>
      <Screen cause={offline} options="save GitHub token" times={10} />
    </ToastProvider>,
  );
  await screen.getByRole("button", { name: "10" }).click();
  await expect.element(page.getByText("Setting not saved")).toBeVisible();
  await expect
    .element(page.getByText("Reconnect to this environment and try again."))
    .toBeVisible();
  expect(page.getByText("Setting not saved").elements()).toHaveLength(1);
});

it("stays silent for a screen that speaks itself, and for a cancelled press", async () => {
  await using screen = await render(
    <ToastProvider timeout={0}>
      <Screen cause={refused} options={undefined} />
      <Screen cause={refused} options={{ label: "open in editor", reportFailure: false }} />
      <Screen cause={Cause.interrupt()} options="open in editor" signal={AbortSignal.abort()} />
      <Screen cause={refused} options="open in editor" times={2} />
    </ToastProvider>,
  );
  for (const button of screen.getByRole("button", { name: "1" }).elements()) {
    (button as HTMLButtonElement).click();
  }
  // The messages come in order, so one of the silent ones would stand before this.
  await screen.getByRole("button", { name: "2" }).click();
  await expect.element(page.getByText("Action failed")).toBeVisible();
  expect(page.getByText("The disk is full.").elements()).toHaveLength(1);
  expect(page.getByText("The connection dropped before this finished.").elements()).toEqual([]);
});
