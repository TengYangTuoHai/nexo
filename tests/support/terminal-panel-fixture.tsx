import { mount, signal, Text, View } from "nsh";
import { Bootstrap } from "nexo/native";
import { DaemonClient, ticketFromBootstrap } from "../../src/daemonClient";
import { DaemonCommands } from "../../src/daemonCommands";

function Fixture() {
  const bootstrap = new Bootstrap();
  const status = signal("Preparing terminal fixtures");
  const ids: string[] = [];
  const client = new DaemonClient({ ticket: () => ticketFromBootstrap(bootstrap) });
  const commands = new DaemonCommands(client);

  async function seed() {
    await bootstrap.ensure();
    await client.start();
    const { workingDirectory } = JSON.parse(bootstrap.paths());
    const registered = await client.request("projects.register", { path: workingDirectory });
    if (!registered.ok) throw new Error(registered.error?.message);
    const projectId = (registered.data as { id: string }).id;
    for (const title of ["Terminal QA A", "Terminal QA B"]) {
      const response = await client.request("threads.create", { title, projectId });
      if (!response.ok) throw new Error(response.error?.message);
      ids.push((response.data as { threadId: string }).threadId);
    }
    status.set("Terminal fixtures ready");
  }

  async function remove() {
    try {
      if (client.connectionState !== "live") {
        await bootstrap.ensure();
        await client.start();
      }
      for (const id of ids) await commands.deleteThread(id);
      status.set("Terminal fixtures deleted");
    } finally {
      await client.stop();
    }
  }

  async function restart() {
    await client.stop();
    const stopped = JSON.parse(bootstrap.stop());
    if (!stopped.ok) throw new Error(stopped.message ?? "Could not stop test daemon");
    for (let attempt = 0; attempt < 100; attempt++) {
      const live = JSON.parse(bootstrap.probe());
      if (live.reason === "NOT_RUNNING" || (live.live && live.daemon?.pid !== stopped.pid)) break;
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    const started = JSON.parse(await bootstrap.ensure());
    if (!started.ok || started.daemon?.pid === stopped.pid) throw new Error(started.message ?? "Test daemon did not restart");
    await client.start();
    status.set("Terminal fixtures restarted");
  }

  async function checkContext() {
    const page = await commands.listMessages(ids[0]);
    const messages = page.messages.filter(({ role }) => role === "user").map(({ content }) =>
      typeof content === "string" ? content : content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n"));
    const sent = messages.find((text) => text.includes("Review this excerpt"));
    if (sent === undefined || !/```text\np?tyok\n```/.test(sent) || sent.includes("nexoptyok")) {
      throw new Error(`Wrong terminal excerpt: ${JSON.stringify(sent)}`);
    }
    status.set("Selected terminal output was sent");
  }

  const showError = (error: unknown) => status.set(String(error));
  void seed().catch(showError);
  return (
    <View>
      <Text>{status()}</Text>
      <View testID="check-terminal-context" onPress={() => void checkContext().catch(showError)}>
        <Text>Check selected output</Text>
      </View>
      <View testID="restart-terminal-daemon" onPress={() => void restart().catch(showError)}>
        <Text>Restart terminal daemon</Text>
      </View>
      <View testID="delete-terminal-fixtures" onPress={() => void remove().catch(showError)}>
        <Text>Delete terminal fixtures</Text>
      </View>
    </View>
  );
}

mount(Fixture);
