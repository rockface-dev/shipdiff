import { expect, it } from "@effect/vitest";

import { renderBootServiceUnit } from "./bootService.ts";

it("the systemd unit never gives up on a server that does not start", () => {
  const unit = renderBootServiceUnit({
    program: ["/base/server"],
    baseDir: "/base",
    logPath: "/base/service.log",
    unitPath: "/units/server.service",
  });
  // systemd ignores a key that stands in the wrong section, with no more than a warning.
  const [unitSection = "", serviceSection = ""] = unit.split("[Service]\n");
  expect(unitSection.split("\n")).toContain("StartLimitIntervalSec=0");
  expect(unit).not.toContain("StartLimitBurst=");
  expect(serviceSection.split("\n")).toEqual(
    expect.arrayContaining([
      "Restart=always",
      "RestartSec=5",
      "RestartSteps=4",
      "RestartMaxDelaySec=30",
    ]),
  );
});
