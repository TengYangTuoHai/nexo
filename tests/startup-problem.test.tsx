import { expect, test } from "nsh/test";
import { startupProblem } from "../src/startupProblem";

test("missing helper explains the installation failure and preserves diagnostic paths", () => {
  const problem = startupProblem(
    { code: "HELPER_NOT_FOUND", message: "no helper binary; tried /Applications/Nexo.app/helper" },
    "/tmp/isolated-nexo",
  );
  expect(problem.title).toBe("Nexo installation is incomplete");
  expect(problem.message.includes("complete release archive")).toBe(true);
  expect(problem.details.includes("HELPER_NOT_FOUND")).toBe(true);
  expect(problem.details.includes("/Applications/Nexo.app/helper")).toBe(true);
  expect(problem.details.includes("/tmp/isolated-nexo/logs")).toBe(true);
  expect(problem.details.includes("/tmp/isolated-nexo/bootstrap.log")).toBe(true);
});

test("other bootstrap failures retain their cause and recovery action", () => {
  const problem = startupProblem({ code: "READINESS_TIMEOUT", message: "daemon did not answer" });
  expect(problem.title).toBe("Nexo could not start");
  expect(problem.message.includes("Retry")).toBe(true);
  expect(problem.details).toBe("READINESS_TIMEOUT: daemon did not answer");
});
