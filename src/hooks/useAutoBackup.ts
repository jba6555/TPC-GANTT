"use client";

import dayjs from "dayjs";
import { useEffect, useRef } from "react";
import type { ChangelogEntry, Project, ProjectTask } from "@/types/scheduler";
import { buildCsvContent, downloadCsv } from "@/lib/csvExport";

/** ISO timestamp of the last backup download. */
const LAST_BACKUP_AT_KEY = "tpc-last-backup-at";
/** Older builds stored only the date (YYYY-MM-DD). */
const LEGACY_LAST_BACKUP_DATE_KEY = "tpc-last-backup-date";

/** End-of-day hour (24h) at which the automatic backup fires if the app is open. */
const EOD_HOUR = 23;

function runBackup(projects: Project[], tasks: ProjectTask[]): void {
  const today = dayjs().format("YYYY-MM-DD");
  const csv = buildCsvContent(projects, tasks);
  const filename = `TPC Project Tracker ${today}.csv`;
  downloadCsv(csv, filename);
  localStorage.setItem(LAST_BACKUP_AT_KEY, new Date().toISOString());
}

/** Millis of the last backup, or 0. A legacy date-only value counts from that day's start. */
function lastBackupMs(): number {
  const at = localStorage.getItem(LAST_BACKUP_AT_KEY);
  if (at) return dayjs(at).valueOf() || 0;
  const legacy = localStorage.getItem(LEGACY_LAST_BACKUP_DATE_KEY);
  return legacy ? dayjs(legacy).startOf("day").valueOf() || 0 : 0;
}

/**
 * Automatically downloads a CSV backup of all projects and tasks:
 *
 *  1. On app load — if there are unbackedup changes from a previous day, the
 *     download fires immediately so no backup is ever lost.
 *  2. At 11 PM — if changes occurred today and no backup was made yet, the
 *     download fires while the app is still open.
 *
 * "Changes" are changelog entries newer than the last backup's timestamp, so
 * edits made later on the same day as a backup are still picked up.
 */
export function useAutoBackup(
  projects: Project[],
  tasks: ProjectTask[],
  changelog: ChangelogEntry[],
  authReady: boolean,
): void {
  // Refs so the interval closure always reads the latest data without needing
  // to be recreated on every Firestore update.
  const projectsRef = useRef<Project[]>(projects);
  const tasksRef = useRef<ProjectTask[]>(tasks);
  const changelogRef = useRef<ChangelogEntry[]>(changelog);
  const hasCheckedMissedRef = useRef(false);

  useEffect(() => { projectsRef.current = projects; }, [projects]);
  useEffect(() => { tasksRef.current = tasks; }, [tasks]);
  useEffect(() => { changelogRef.current = changelog; }, [changelog]);

  // ── Missed-backup check ───────────────────────────────────────────────────
  // Runs once after auth + the initial changelog load settle.  If the most
  // recent change date is before today and hasn't been backed up, download now.
  useEffect(() => {
    if (!authReady || changelog.length === 0 || hasCheckedMissedRef.current) return;
    hasCheckedMissedRef.current = true;

    const startOfToday = dayjs().startOf("day").valueOf();
    const lastBackup = lastBackupMs();

    // Latest change on a previous day.
    let latestEarlierChange = 0;
    for (const entry of changelog) {
      const ms = dayjs(entry.timestamp).valueOf();
      if (ms < startOfToday && ms > latestEarlierChange) latestEarlierChange = ms;
    }

    // Back up if a previous day has changes made after the last backup.
    if (latestEarlierChange > lastBackup) {
      runBackup(projects, tasks);
    }
  }, [authReady, changelog, projects, tasks]);

  // ── End-of-day scheduled backup ───────────────────────────────────────────
  // Polls every 60 s. At 11 PM, if changes exist today and no backup was made,
  // triggers the download automatically.
  useEffect(() => {
    if (!authReady) return;

    const checkEndOfDay = () => {
      const now = dayjs();
      if (now.hour() < EOD_HOUR) return;

      const lastBackup = lastBackupMs();
      const startOfToday = now.startOf("day").valueOf();
      const unsavedChangesToday = changelogRef.current.some((e) => {
        const ms = dayjs(e.timestamp).valueOf();
        return ms >= startOfToday && ms > lastBackup;
      });
      if (!unsavedChangesToday) return;

      runBackup(projectsRef.current, tasksRef.current);
    };

    const intervalId = setInterval(checkEndOfDay, 60_000);
    return () => clearInterval(intervalId);
  }, [authReady]);
}
