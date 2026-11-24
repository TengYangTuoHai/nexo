/** A transport submission owns a snapshot of one composer's input. It never owns
 * transcript or run state; those arrive from the daemon's projection. */
export type SubmissionComposer<Image, File> = {
  view: number;
  revision: number;
  text: string;
  images: readonly Image[];
  /** Files are optional so callers that predate them keep the same shape. */
  files?: readonly File[];
};

export type SubmissionRemoval<Image, File> = {
  clearText: boolean;
  removeImages: readonly Image[];
  removeFiles: readonly File[];
};

export class SubmissionDraft<Image extends { id: string }, File extends { id: string }> {
  private view: number;
  private admitted = false;
  private cleared = false;

  constructor(readonly snapshot: SubmissionComposer<Image, File>, private readonly initialSession = false) {
    this.view = snapshot.view;
  }

  owns(view: number): boolean { return this.view === view; }

  /** An accepted draft becomes its newly created thread in the same navigation. */
  moveTo(view: number): void { this.view = view; }

  removalFor(current: SubmissionComposer<Image, File>): SubmissionRemoval<Image, File> | null {
    if (!this.owns(current.view)) return null;
    const clearText = current.revision === this.snapshot.revision && current.text === this.snapshot.text;
    const snapshotFiles = this.snapshot.files ?? [];
    const currentFiles = current.files ?? [];
    const submitted = new Set(this.snapshot.images.map((image) => image.id));
    const submittedFiles = new Set(snapshotFiles.map((file) => file.id));
    return {
      clearText,
      removeImages: current.images.filter((image) => submitted.has(image.id)),
      removeFiles: currentFiles.filter((file) => submittedFiles.has(file.id)),
    };
  }

  accept(current: SubmissionComposer<Image, File>): SubmissionRemoval<Image, File> | null {
    if (this.admitted) return null;
    this.admitted = true;
    const removal = this.removalFor(current);
    this.cleared = removal !== null && removal.clearText
      && current.images.length === this.snapshot.images.length
      && current.images.every((image, index) => image.id === this.snapshot.images[index].id)
      && (current.files ?? []).length === (this.snapshot.files ?? []).length
      && (current.files ?? []).every((file, index) => file.id === this.snapshot.files?.[index]?.id);
    return removal;
  }

  /** Admission may have persisted a failed message/run before initial options
   * were applied. Preserve only that input intent, never a copy of the selection. */
  retryRequiresInitialSession(view: number, failure: { promptDispatched: boolean | null; outcomeUnknown: boolean }): boolean {
    return this.initialSession && this.owns(view) && failure.promptDispatched === false && !failure.outcomeUnknown;
  }

  /** Only a known, undispatched failure may call this. New input and navigation
   * always win, including a new input the person subsequently erased. */
  canRestore(current: SubmissionComposer<Image, File>): boolean {
    return this.cleared && this.owns(current.view) && current.revision === this.snapshot.revision
      && current.text === "" && current.images.length === 0 && (current.files?.length ?? 0) === 0;
  }
}
