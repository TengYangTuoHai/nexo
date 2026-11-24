import { RemoteEnvironments } from "nexo/native";
import { DaemonClient, ticketFromBootstrap } from "../src/daemonClient";
import { DaemonCommands } from "../src/daemonCommands";

export async function coldSession(target: string, workspace: string): Promise<void> {
  const remote = new RemoteEnvironments();
  const client = new DaemonClient({ ticket: () => ticketFromBootstrap({ ticket: () => remote.ticket(target) }) });
  const commands = new DaemonCommands(client);
  let threadId: string | undefined;
  try {
    const ready = JSON.parse(await remote.ensure(target));
    if (!ready.ok) throw new Error(ready.message);
    await client.start();
    const project = await commands.registerProject({ path: workspace });
    threadId = (await commands.createThread({ title: "Release smoke", agent: "pi", projectId: project.id })).threadId;
    await commands.send(threadId, "Release smoke");
    for (let attempt = 0; attempt < 100; attempt++) {
      const { messages } = await commands.listMessages(threadId);
      if (messages.some(message => message.role === "assistant" && JSON.stringify(message.content).includes("Scripted reply"))) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error("Remote Pi did not complete its turn");
  } finally {
    try {
      if (threadId) await commands.deleteThread(threadId);
    } finally {
      await client.stop();
      remote.disconnect(target);
    }
  }
}
