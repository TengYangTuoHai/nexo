import { describe, expect, test } from "nsh/test";
import { SubmissionDraft } from "../src/composerSubmission";

const image = { id: "image-1", preview: "blob:retained-until-final" };
const snapshot = { view: 1, revision: 3, text: "the original prompt", images: [image] };

describe("a composer's admitted input", () => {
  test("accepting removes only the submitted input, once", () => {
    const submission = new SubmissionDraft(snapshot);
    expect(submission.accept(snapshot)).toEqual({ clearText: true, removeImages: [image], removeFiles: [] });
    expect(submission.accept(snapshot)).toBeNull();
    expect(submission.canRestore({ ...snapshot, text: "", images: [] })).toBe(true);
    // The retained draft image still carries its original preview on known failure.
    expect(submission.snapshot.images[0]).toBe(image);
  });

  test("typing while admission waits preserves the new text and attachment", () => {
    const later = { id: "image-2", preview: "blob:new-image" };
    const submission = new SubmissionDraft(snapshot);
    expect(submission.accept({ ...snapshot, revision: 4, text: "a new prompt", images: [image, later] }))
      .toEqual({ clearText: false, removeImages: [image], removeFiles: [] });
    expect(submission.canRestore({ ...snapshot, revision: 4, text: "", images: [] })).toBe(false);
  });

  test("a later identical edit is not the original input", () => {
    const submission = new SubmissionDraft(snapshot);
    expect(submission.accept({ ...snapshot, revision: 5 })?.clearText).toBe(false);
  });

  test("switching away and returning cannot let an old callback own a new draft", () => {
    const submission = new SubmissionDraft(snapshot);
    expect(submission.owns(2)).toBe(false);
    expect(submission.accept({ ...snapshot, view: 3 })).toBeNull();
    expect(submission.canRestore({ ...snapshot, view: 3, text: "", images: [] })).toBe(false);
  });

  test("known preparation failure can restore in the accepted thread", () => {
    const submission = new SubmissionDraft(snapshot);
    submission.accept(snapshot);
    submission.moveTo(2);
    expect(submission.canRestore({ ...snapshot, view: 2, text: "", images: [] })).toBe(true);
    expect(submission.canRestore({ ...snapshot, view: 3, text: "", images: [] })).toBe(false);
  });

  test("new typing, attachments, and edits subsequently erased always win over recovery", () => {
    const submission = new SubmissionDraft(snapshot);
    submission.accept(snapshot);
    expect(submission.canRestore({ ...snapshot, text: "new input", images: [] })).toBe(false);
    expect(submission.canRestore({ ...snapshot, text: "", images: [image] })).toBe(false);
    expect(submission.canRestore({ ...snapshot, revision: 4, text: "", images: [] })).toBe(false);
  });

  test("an initial selection survives a known failed admission in the accepted composer", () => {
    const submission = new SubmissionDraft(snapshot, true);
    submission.accept(snapshot);
    submission.moveTo(2);
    const failure = { promptDispatched: false, outcomeUnknown: false };
    expect(submission.retryRequiresInitialSession(2, failure)).toBe(true);
    // The input can be restored even though the daemon already persisted a failed turn.
    expect(submission.canRestore({ ...snapshot, view: 2, text: "", images: [] })).toBe(true);
    expect(submission.retryRequiresInitialSession(3, failure)).toBe(false);
  });

  test("a normal existing thread's cold failure never acquires a global initial preference", () => {
    const submission = new SubmissionDraft(snapshot);
    submission.accept(snapshot);
    expect(submission.retryRequiresInitialSession(1, { promptDispatched: false, outcomeUnknown: false })).toBe(false);
  });

  test("dispatched and unknown outcomes never authorize retrying an initial selection", () => {
    const submission = new SubmissionDraft(snapshot, true);
    submission.accept(snapshot);
    for (const failure of [
      { promptDispatched: true, outcomeUnknown: false },
      { promptDispatched: false, outcomeUnknown: true },
      { promptDispatched: null, outcomeUnknown: false },
    ]) expect(submission.retryRequiresInitialSession(1, failure)).toBe(false);
  });

  test("a final response can admit a draft whose accepted frame was lost", () => {
    const submission = new SubmissionDraft(snapshot);
    // The final response/reconciled receipt takes the same admission path.
    const finalAdmission = submission.accept(snapshot);
    expect(finalAdmission?.clearText).toBe(true);
    submission.moveTo(2);
    expect(submission.accept({ ...snapshot, view: 2 })).toBeNull();
  });
});
