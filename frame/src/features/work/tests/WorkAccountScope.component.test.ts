import "$styles/global.css";
import { expect, test, vi } from "vitest";
import { render } from "vitest-browser-svelte";
import { page, userEvent } from "vitest/browser";
import { WorkEnvironmentSession } from "$domain/work-environment";
import type { WorkEnvironmentSnapshot } from "$shared/ipc/bindings";
import { tabFixture } from "$shared/testing/fixtures";
import WorkEnvironmentWorkspace from "../components/WorkEnvironmentWorkspace.svelte";
const native = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("$shared/ipc/bindings", async () => {
  const { mockComposerBindings } = await import("./composer-fixtures");
  return mockComposerBindings({ faviconProbe: async () => true, workCall: native.call });
});

const profile = "00000000000000000000000001";
const tabElement = "00000000000000000000000004";

async function mountCanvas() {
  await page.viewport(1200, 800);
  const { workSession } = await import("$domain/work");
  const { projection } = await import("./environment-fixtures");
  const snapshot: WorkEnvironmentSnapshot = {
    version: 1,
    id: "00000000000000000000000003",
    profile,
    space: "00000000000000000000000002",
    title: "Sprint",
    lifecycle: "active",
    revision: "1",
    elements: [{ id: tabElement, area: null, reference: { kind: "browser", tab: "tab-1" } }],
    areas: [],
    view: {
      revision: "1",
      x: 0,
      y: 0,
      zoom_milli: 1000,
      placements: [{ element: tabElement, x: 80, y: 80, width: 320, height: 200 }],
    },
  };
  native.call.mockResolvedValue({
    version: 1,
    profile,
    reply: { kind: "environment", reply: { kind: "snapshot", snapshot } },
  });
  const environment = new WorkEnvironmentSession(profile, snapshot.space);
  environment.snapshot = snapshot;
  environment.selected = snapshot.id;
  const objective = workSession(profile)!;
  vi.spyOn(objective, "start").mockResolvedValue();
  vi.spyOn(objective, "open").mockResolvedValue(true);
  const create = vi.spyOn(objective, "create").mockImplementation(async (text) => {
    objective.selected = "objective";
    objective.projection = {
      ...projection,
      executions: [],
      work: { ...projection.work, profile, status: "draft", objective: text },
    };
    return "objective";
  });
  const operation = vi.spyOn(objective.operations, "begin").mockImplementation(async (input) => ({
    id: "operation",
    input,
    state: { kind: "pending", work: "objective" },
  }));
  const run = vi.spyOn(objective, "run").mockResolvedValue(true);
  for (const spy of [create, operation, run]) spy.mockClear();
  vi.spyOn(environment, "edit").mockResolvedValue(true);
  const screen = await render(WorkEnvironmentWorkspace, {
    session: environment,
    tabs: [
      tabFixture({ id: "tab-1", title: "Sprint 42", url: "https://app.notion.com/p/Sprint-42" }),
    ],
    spaceName: "Personal",
    aiEnabled: true,
    onopen: vi.fn(),
    onnewtab: vi.fn(),
  });
  const root = screen.container.querySelector(".environment") as HTMLElement;
  root.style.height = "720px";
  root.style.width = "1100px";
  const composer = screen.getByRole("textbox", { name: "What do you want to do?", exact: true });
  return { screen, environment, objective, snapshot, create, operation, run, composer };
}

test.each(["draft", "canvas"] as const)(
  "a different %s after the canvas saves requires another Send",
  async (change) => {
    const { screen, composer, environment, snapshot, create, run } = await mountCanvas();
    const { OwnedObjects } = await import("$domain/resources");
    let finish!: (saved: boolean) => void;
    const wait = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const flush = vi.spyOn(OwnedObjects.prototype, "flushAll").mockReturnValueOnce(wait);
    const prepare = vi.spyOn(environment, "prepareComposer");
    try {
      await composer.fill("First request");
      const send = screen.getByRole("button", { name: "Send", exact: true });
      await send.click();
      expect(flush).toHaveBeenCalledOnce();
      if (change === "draft") await composer.fill("A new draft");
      else environment.snapshot = { ...snapshot, id: "00000000000000000000000005" };
      finish(true);
      await environment.flushComposer();
      expect(prepare).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
      const text = change === "draft" ? "A new draft" : "First request";
      await expect.element(composer).toHaveValue(text);

      await send.click();
      await expect.poll(() => run.mock.calls.length).toBe(1);
      expect(create.mock.calls.map(([request]) => request)).toEqual([text]);
    } finally {
      finish(true);
      flush.mockRestore();
      await screen.unmount();
      environment.dispose();
    }
  },
);

test.each(["attach", "open"] as const)(
  "a failed %s can resume the same request without creating another objective",
  async (step) => {
    const { screen, composer, environment, objective, create, run } = await mountCanvas();
    const attach = vi.mocked(environment.edit);
    if (step === "attach") attach.mockResolvedValueOnce(false);
    else vi.mocked(objective.open).mockResolvedValueOnce(false);
    await composer.fill("Continue the saved request");
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => environment.objectiveToAttach).toBe("objective");
    expect(run).not.toHaveBeenCalled();
    await expect.element(composer).toHaveValue("Continue the saved request");
    const resume = screen.getByRole("button", { name: "Continue sending" });
    await expect.element(resume).toBeEnabled();
    await resume.click();
    await expect.poll(() => run.mock.calls.length).toBe(1);
    expect(create).toHaveBeenCalledOnce();
    expect(attach).toHaveBeenCalledTimes(step === "attach" ? 2 : 1);
    expect(environment.objectiveSubmission).toBeNull();
    await expect.element(composer).toHaveValue("");
    await screen.unmount();
    environment.dispose();
  },
);

test("a create confirmed after switching canvas stays with the original request", async () => {
  const { screen, composer, environment, snapshot, create, run } = await mountCanvas();
  const accept = create.getMockImplementation()!;
  create.mockImplementationOnce(async (request) => {
    environment.snapshot = { ...snapshot, id: "00000000000000000000000005" };
    return accept(request);
  });
  await composer.fill("Stay on this canvas");
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Return to the request" })).toBeVisible();
  expect(environment.edit).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  environment.snapshot = snapshot;
  await screen.getByRole("button", { name: "Continue sending" }).click();
  await expect.poll(() => run.mock.calls.length).toBe(1);
  expect(create).toHaveBeenCalledOnce();
  expect(environment.edit).toHaveBeenCalledOnce();
  await screen.unmount();
  environment.dispose();
});

test("a request left on another canvas can only resume there", async () => {
  const { screen, composer, environment, snapshot, create, run } = await mountCanvas();
  const attach = vi.mocked(environment.edit).mockImplementationOnce(async () => {
    environment.snapshot = { ...snapshot, id: "00000000000000000000000005" };
    return false;
  });
  const back = vi.spyOn(environment, "open").mockImplementation(async () => {
    environment.snapshot = snapshot;
    return true;
  });
  await composer.fill("Stay on this canvas");
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  await screen.getByRole("button", { name: "Return to the request" }).click();
  expect(back).toHaveBeenCalledExactlyOnceWith(snapshot.id);
  expect(attach).toHaveBeenCalledOnce();
  expect(run).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Continue sending" }).click();
  await expect.poll(() => run.mock.calls.length).toBe(1);
  expect(create).toHaveBeenCalledOnce();
  expect(attach).toHaveBeenCalledTimes(2);
  await screen.unmount();
  environment.dispose();
});

test("all open tabs is consent for one request, shown in the composer", async () => {
  const { screen, environment, snapshot, run, composer } = await mountCanvas();
  await screen
    .getByRole("toolbar", { name: "Work tools" })
    .getByRole("button", { name: "Add to canvas", exact: true })
    .click();
  const all = screen.getByRole("checkbox", { name: /All open tabs/ });
  await expect
    .element(
      screen.getByText("Titles and addresses of the tabs in this window, not their contents", {
        exact: true,
      }),
    )
    .toBeVisible();
  await all.click();
  await expect.element(all).toBeChecked();
  await userEvent.keyboard("{Escape}");
  // Context is shown when the compact composer is engaged.
  await composer.click();
  await expect.element(screen.getByText("Using your open tabs", { exact: true })).toBeVisible();
  await composer.fill("What am I researching?");
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => run.mock.calls.length).toBe(1);
  expect(run.mock.calls[0]![0]).toEqual({ environment: snapshot.id, items: [], tabs: true });
  // For this request only: the next one starts without it.
  await expect
    .element(screen.getByText("Using your open tabs", { exact: true }))
    .not.toBeInTheDocument();
  await screen.unmount();
  environment.dispose();
});
