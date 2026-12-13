import { useCallback, useState } from 'react';

/**
 * There are no accounts: a project's link is its key. Remembering the links in this
 * browser is what lets someone come back to their projects.
 */
export interface RecentProject {
  id: string;
  name: string;
  openedAt: string;
}

const KEY = 'build-coach:projects';

function read(): RecentProject[] {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as RecentProject[]).filter((p) => typeof p?.id === 'string') : [];
  } catch {
    return [];
  }
}

function write(list: RecentProject[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 8)));
  } catch {
    // Storage can be blocked or full. Remembering projects is a convenience, never required.
  }
}

export function remember(project: { id: string; name: string }): void {
  write([{ id: project.id, name: project.name, openedAt: new Date().toISOString() }, ...read().filter((p) => p.id !== project.id)]);
}

export function forget(id: string): void {
  write(read().filter((p) => p.id !== id));
}

export function useRecentProjects(): [RecentProject[], () => void] {
  const [list, setList] = useState(read);
  const refresh = useCallback(() => setList(read()), []);
  return [list, refresh];
}
