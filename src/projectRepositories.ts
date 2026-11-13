/** Window-local, derived repository identities. Each daemon is probed serially,
 * so opening a sidebar never creates one subprocess per project at once. */
import { signal } from "nsh";
import type { DaemonCommands } from "./daemonCommands";

export type RepositoryProject = { id: string; daemonId: string; path: string };
type RecordEntry = { path: string; key: string | null; expiresAt: number };
type Worker = { daemon: DaemonCommands; queue: RepositoryProject[]; current: RepositoryProject | null; generation: number; running: boolean };

export class ProjectRepositories {
  private readonly entries = new Map<string, RecordEntry>();
  private readonly workers = new Map<string, Worker>();
  private readonly revision = signal(0);
  private notification: ReturnType<typeof setTimeout> | null = null;
  private active = 0;
  private disposed = false;

  key(id: string): string | null {
    this.revision();
    return this.entries.get(id)?.key ?? null;
  }

  /** Reconcile on a projects.list response; new or expired keys are read lazily. */
  refresh(environment: string, daemon: DaemonCommands, projects: RepositoryProject[]): void {
    if (this.disposed) return;
    const ids = new Set(projects.map((project) => project.id));
    for (const [id, owner] of this.owners) {
      // IDs are scoped; remove entries and in-flight ownership from this environment only.
      if (owner === environment && !ids.has(id)) { this.entries.delete(id); this.owners.delete(id); }
    }
    let worker = this.workers.get(environment);
    if (!worker || worker.daemon !== daemon) {
      if (worker) {
        worker.generation++;
        // A reconnected daemon can have gained the capability since the last read.
        for (const [id, owner] of this.owners) if (owner === environment) {
          const entry = this.entries.get(id);
          if (entry) entry.expiresAt = 0;
        }
      }
      worker = { daemon, queue: [], current: null, generation: 0, running: false };
      this.workers.set(environment, worker);
    }
    const now = Date.now();
    worker.queue = projects.filter((project) => {
      const entry = this.entries.get(project.id);
      return !(worker!.current?.id === project.id && worker!.current?.path === project.path) && (!entry || entry.path !== project.path || entry.expiresAt <= now);
    }).reverse();
    for (const project of projects) this.owners.set(project.id, environment);
    this.pump();
  }

  private pump(): void {
    if (this.disposed) return;
    for (const [environment, worker] of this.workers) {
      if (this.active >= 4) break;
      if (worker.running || worker.queue.length === 0) continue;
      this.active++;
      void this.run(environment, worker).finally(() => { this.active--; this.pump(); });
    }
  }

  private readonly owners = new Map<string, string>();

  clear(environment: string): void {
    const worker = this.workers.get(environment);
    if (worker) { worker.generation++; this.workers.delete(environment); }
    let changed = false;
    for (const [id, owner] of this.owners) if (owner === environment) {
      this.owners.delete(id);
      changed = this.entries.delete(id) || changed;
    }
    if (changed) this.notify();
  }

  private async run(environment: string, worker: Worker): Promise<void> {
    worker.running = true;
    const generation = worker.generation;
    try {
      while (worker.queue.length > 0 && this.workers.get(environment) === worker && generation === worker.generation) {
        const project = worker.queue.pop()!;
        worker.current = project;
        let key: string | null = null;
        let resolved = false;
        try { key = await worker.daemon.projectRepository(project.daemonId); resolved = true; } catch { /* retain a prior key and retry later */ }
        if (this.workers.get(environment) !== worker || generation !== worker.generation) return;
        if (this.owners.get(project.id) !== environment) { worker.current = null; continue; }
        const prior = this.entries.get(project.id);
        if (!resolved && prior?.path === project.path) key = prior.key;
        this.entries.set(project.id, { path: project.path, key, expiresAt: Date.now() + (resolved && key !== null ? 900_000 : 60_000) });
        if (prior?.key !== key || prior?.path !== project.path) this.notify();
        worker.current = null;
      }
    } finally { worker.current = null; worker.running = false; }
  }

  dispose(): void {
    this.disposed = true;
    for (const worker of this.workers.values()) worker.generation++;
    this.workers.clear();
    if (this.notification !== null) clearTimeout(this.notification);
    this.notification = null;
  }

  private notify(): void {
    if (this.notification !== null) return;
    this.notification = setTimeout(() => { this.notification = null; this.revision.set(this.revision() + 1); }, 100);
  }
}
