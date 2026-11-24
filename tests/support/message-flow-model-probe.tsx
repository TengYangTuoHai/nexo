import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import {
  changeComposerDraft, connectionError, dismissThread, dispatchPrompt, draft, draftFiles,
  loadOlderMessages, loadingOlderMessages, openThread, pendingSubmissionEcho, projects,
  scopeProject, startNewThread, submissionLocked,
} from "../../src/appModel";
import { applyEvent, applySnapshot, clearProjection, projectedMessages } from "../../src/daemonProjection";
import type { SubmitAnswer } from "../../src/daemonCommands";
import { commandsForEnvironment, environmentSession, startEnvironment, stopEnvironment } from "../../src/environments";
import type { Message, Snapshot, SubmissionAccepted, TranscriptPage } from "../../src/protocol";
import { PROTOCOL_FIXTURES } from "../../src/protocolFixtures";
import { activeThreadId } from "../../src/threads";

const fixture = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;
const project = scopeProject({ id: "test-project", label: "Draft project", path: "/tmp" }, "local");

function message(threadId: string, id: string, text: string, throughSeq: number): Message {
  return { ...fixture.transcript!.messages[0]!, threadId, id, content: text, throughSeq };
}

function page(threadId: string, messages: Message[], nextCursor: string | null, throughSeq: number): TranscriptPage {
  return { threadId, messages, nextCursor, throughSeq, truncated: nextCursor !== null, totalMessages: messages.length, calls: [] };
}

function snapshot(threadId: string, transcript: TranscriptPage): Snapshot {
  return {
    ...fixture, scope: { kind: "thread", threadId }, throughSeq: transcript.throughSeq,
    threads: {
      ...fixture.threads,
      items: [{ ...fixture.threads.items[0]!, id: threadId, title: threadId, run: null }],
    },
    transcript, queue: null, setup: null, jobs: [], runtime: null,
  };
}

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Value>((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
}

async function until(predicate: () => boolean): Promise<void> {
  for (let count = 0; count < 200 && !predicate(); count++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert(predicate(), "Expected the pending operation to advance");
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function checkDraftEcho() {
  await startEnvironment("local");
  const daemon = commandsForEnvironment("local");
  assert(daemon !== null, environmentSession("local")?.error || "Expected the isolated daemon");
  projects.set({ [project.id]: project });
  const target = daemon;
  const original = target.submit;
  const subscribe = target.subscribe;
  const unsubscribe = target.unsubscribe;
  target.subscribe = async () => {};
  target.unsubscribe = () => {};
  try {
    for (const [index, delayed] of [false, true].entries()) {
      const request = deferred<SubmitAnswer>();
      const bytes = deferred<ArrayBuffer>();
      let accept: ((accepted: SubmissionAccepted) => void) | undefined;
      target.submit = (_input, accepted) => {
        accept = accepted;
        return request.promise;
      };
      startNewThread(project.id);
      changeComposerDraft("Words from A");
      const file = new File(["A document"], "A.txt", { type: "text/plain" });
      draftFiles.set([{
        id: "a", file: delayed ? { arrayBuffer: () => bytes.promise } as File : file,
        name: file.name, size: file.size, type: file.type,
      }]);
      dispatchPrompt();
      if (!delayed) {
        await until(() => accept !== undefined);
        const echo = pendingSubmissionEcho();
        assert(echo?.text === "Words from A" && echo.files[0]?.name === "A.txt", "Draft A should show its text and file");
      }

      if (delayed) {
        applySnapshot(snapshot("existing-b", page("existing-b", [], null, 21)));
        openThread("existing-b");
        assert(draft() === "" && draftFiles().length === 0, "Leaving for a thread should discard A's submitted editor input");
      } else startNewThread(project.id);
      changeComposerDraft("Words from B");
      const otherFile = new File(["B document"], "B.txt", { type: "text/plain" });
      draftFiles.set([{ id: "b", file: otherFile, name: otherFile.name, size: otherFile.size, type: otherFile.type }]);
      assert(pendingSubmissionEcho() === null, "Draft A should disappear on navigation");
      if (delayed) bytes.resolve(await file.arrayBuffer());
      await until(() => accept !== undefined);
      assert(pendingSubmissionEcho() === null, "A late attachment read should keep draft A out of B");
      const identity = { threadId: `accepted-a-${index}`, runId: `run-${index}`, messageId: `message-${index}` };
      accept!({ ...identity, requestId: `request-${index}`, commandId: `command-${index}` });
      request.resolve({ ...identity, disposition: null });
      await request.promise;
      assert(activeThreadId() === (delayed ? "existing-b" : null) && draft() === "Words from B", "Accepting A should keep the editor on B");
      assert(draftFiles().map((file) => file.name).join() === "B.txt" && pendingSubmissionEcho() === null, "Accepting A should preserve only B's file");
    }

    startNewThread(project.id);
    const request = deferred<SubmitAnswer>();
    let accept: ((accepted: SubmissionAccepted) => void) | undefined;
    target.submit = (_input, accepted) => { accept = accepted; return request.promise; };
    changeComposerDraft("Retry in this draft");
    dispatchPrompt();
    await until(() => accept !== undefined);
    request.reject(new Error("submission unavailable"));
    await until(() => !submissionLocked());
    assert(draft() === "Retry in this draft" && pendingSubmissionEcho() === null, "A rejected send should retain its input");

    const retry = deferred<SubmitAnswer>();
    accept = undefined;
    target.submit = (_input, accepted) => { accept = accepted; return retry.promise; };
    dispatchPrompt();
    await until(() => accept !== undefined);
    const identity = { threadId: "confirmed", runId: "run", messageId: "prompt" };
    accept!({ ...identity, requestId: "retry-request", commandId: "retry-command" });
    assert(activeThreadId() === "confirmed" && draft() === "", "Acceptance should move the draft into its thread");
    const echo = pendingSubmissionEcho();
    assert(echo?.threadId === "confirmed" && echo.runId === "run" && echo.acceptedMessageId === "prompt", "The echo should bind to the accepted identity");
    applyEvent({
      threadId: "confirmed", seq: 51, atMs: 51, epoch: null, epochSeq: null, commandId: null,
      body: { kind: "messageUpsert", message: message("confirmed", "prompt", "Retry in this draft", 51) },
    });
    assert(pendingSubmissionEcho() === null, "The persisted message should replace the echo");
    retry.resolve({ ...identity, disposition: null });
    await retry.promise;
  } finally {
    if (activeThreadId() !== null) dismissThread(activeThreadId()!);
    target.submit = original;
    target.subscribe = subscribe;
    target.unsubscribe = unsubscribe;
    await stopEnvironment("local");
    clearProjection();
  }
}

async function checkHistory() {
  await startEnvironment("local");
  const daemon = commandsForEnvironment("local");
  assert(daemon !== null, environmentSession("local")?.error || "Expected the isolated daemon");
  const target = daemon;
  const list = target.listMessages;
  const subscribe = target.subscribe;
  const unsubscribe = target.unsubscribe;
  target.subscribe = async () => {};
  target.unsubscribe = () => {};
  try {
    const first = "thread-a";
    const second = "thread-b";
    applySnapshot(snapshot(first, page(first, [message(first, "latest-a", "Latest A", 10)], "cursor-a", 10)));
    applySnapshot(snapshot(second, page(second, [message(second, "latest-b", "Latest B", 10)], "cursor-b", 10)));
    const oldA = deferred<TranscriptPage>();
    const failedB = deferred<TranscriptPage>();
    let calls = 0;
    target.listMessages = (id, { cursor } = {}) => {
      calls++;
      assert(cursor === (id === first ? "cursor-a" : "cursor-b"), "Each request should use its thread's cursor");
      return id === first ? oldA.promise : failedB.promise;
    };
    openThread(first);
    const pending = loadOlderMessages();
    await loadOlderMessages();
    assert(Number(calls) === 1, "There should be one request per page");
    openThread(second);
    const failure = loadOlderMessages();
    assert(Number(calls) === 2, "The new thread should load while the old request settles");
    oldA.resolve(page(first, [message(first, "early-a", "Older A", 5)], null, 10));
    await pending;
    assert(projectedMessages(first).map((entry) => entry.text).join() === "Latest A", "The old response should be discarded");
    assert(loadingOlderMessages(), "The old response should leave the current request active");
    failedB.reject(new Error("offline once"));
    await failure;
    assert(connectionError().includes("offline once") && !loadingOlderMessages(), "A failed page should report the error and allow a retry");
    target.listMessages = async () => page(second, [message(second, "early-b", "Older B", 5)], null, 10);
    await loadOlderMessages();
    assert(projectedMessages(second).map((entry) => entry.text).join() === "Older B,Latest B", "The retry should prepend history");
  } finally {
    if (activeThreadId() !== null) dismissThread(activeThreadId()!);
    target.listMessages = list;
    target.subscribe = subscribe;
    target.unsubscribe = unsubscribe;
    await stopEnvironment("local");
    clearProjection();
  }
}

function Probe() {
  const result = signal("");
  const run = (check: () => Promise<void>) => {
    result.set("Checking");
    void check().then(() => result.set("Passed"), (error: Error) => result.set(error.message));
  };
  return (
    <View>
      <Button onPress={() => run(checkDraftEcho)}><Text>Check draft echo</Text></Button>
      <Button onPress={() => run(checkHistory)}><Text>Check history pager</Text></Button>
      <Text testID="result">{result()}</Text>
    </View>
  );
}

mount(Probe);
