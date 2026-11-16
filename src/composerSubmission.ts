/** A transport submission owns a snapshot of one composer's input. It never owns
 * transcript or run state; those arrive from the daemon's projection. */
export type SubmissionComposer<Image> = {
  view: number;
  revision: number;
  text: string;
  images: readonly Image[];
};

export class SubmissionDraft<Image extends { id: string }> {
  private view: number;
  private admitted = false;
  private cleared = false;

  constructor(readonly snapshot: SubmissionComposer<Image>, private readonly initialSession = false) {
    this.view = snapshot.view;
  }

  owns(view: number): boolean { return this.view === view; }

  /** An accepted draft becomes its newly created thread in the same navigation. */
  moveTo(view: number): void { this.view = view; }

  accept(current: SubmissionComposer<Image>): { clearText: boolean; removeImages: readonly Image[] } | null {
    if (this.admitted) return null;
    this.admitted = true;
    if (!this.owns(current.view)) return null;
    const clearText = current.revision === this.snapshot.revision && current.text === this.snapshot.text;
    this.cleared = clearText && current.images.length === this.snapshot.images.length
      && current.images.every((image, index) => image.id === this.snapshot.images[index].id);
    const submitted = new Set(this.snapshot.images.map((image) => image.id));
    return { clearText, removeImages: current.images.filter((image) => submitted.has(image.id)) };
  }

  /** Admission may have persisted a failed message/run before initial options
   * were applied. Preserve only that input intent, never a copy of the selection. */
  retryRequiresInitialSession(view: number, failure: { promptDispatched: boolean | null; outcomeUnknown: boolean }): boolean {
    return this.initialSession && this.owns(view) && failure.promptDispatched === false && !failure.outcomeUnknown;
  }

  /** Only a known, undispatched failure may call this. New input and navigation
   * always win, including a new input the person subsequently erased. */
  canRestore(current: SubmissionComposer<Image>): boolean {
    return this.cleared && this.owns(current.view) && current.revision === this.snapshot.revision
      && current.text === "" && current.images.length === 0;
  }
}
