/** A project ID is only unique within the daemon that assigned it. Encode the
 * environment and the daemon's ID together for window-local lookups. */
export function scopedProjectId(environmentId: string, projectId: string): string {
  return JSON.stringify([environmentId, projectId]);
}
