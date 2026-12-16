"use client";

import dayjs from "dayjs";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import GanttScheduler from "@/components/GanttScheduler";
import CalendarEventInbox from "@/components/CalendarEventInbox";
import { logout, subscribeToAuth, waitForSignedInSession } from "@/lib/auth";
import HistoryLog from "@/components/HistoryLog";
import AssignedToManager from "@/components/AssignedToManager";
import UserManager from "@/components/UserManager";
import CsvBulkUpload from "@/components/CsvBulkUpload";
import { isEmailAllowlisted, isEmailAllowlistedWithoutFirestore, isPermissionDeniedError } from "@/lib/allowedUsers";
import {
  createProject,
  createTask,
  deleteProjectAndTasks,
  deleteTask,
  fetchChangelogFromServer,
  logTimelineChangeFromClient,
  revertChange,
  saveAllowedUsers,
  saveAssignedOptions,
  setMyMilestoneStar,
  setTaskDependencies,
  subscribeToMyMilestoneStars,
  subscribeToProjects,
  subscribeToAllTasks,
  probeFirestoreServerRead,
  subscribeToChangelog,
  subscribeToAssignedOptions,
  subscribeToAllowedUsers,
  updateTask,
  updateTaskDates,
  writeTestChangelogEntry,
} from "@/lib/db";
import type {
  AssignedOption,
  BulkImportCsvRow,
  ChangelogEntry,
  Project,
  ProjectInput,
  ProjectTask,
  AssignedTo,
  MilestoneImportance,
  TaskDependency,
  TaskType,
} from "@/types/scheduler";
import { DEFAULT_ASSIGNED_OPTIONS } from "@/types/scheduler";
import { useAutoBackup } from "@/hooks/useAutoBackup";
import { useCalendarInbox } from "@/hooks/useCalendarInbox";
import { getFirebaseProjectId, resetFirestoreClient } from "@/lib/firebase";
import { formatFirestoreError, isFirestorePermissionError } from "@/lib/firestoreErrors";
import { getAuthTokenDiagnostics } from "@/lib/authDiagnostics";
import { buildCsvContent, downloadCsv } from "@/lib/csvExport";

export default function Home() {
  const APP_VERSION = "frozen-col-v20";
  const [authReady, setAuthReady] = useState(false);
  const [userId, setUserId] = useState<string>("");
  const [userEmail, setUserEmail] = useState<string>("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [allTasks, setAllTasks] = useState<ProjectTask[]>([]);
  /** This user's own major/minor choice per task id (userPrefs/{uid}). */
  const [myStars, setMyStars] = useState<Record<string, MilestoneImportance>>({});
  const [historyOpen, setHistoryOpen] = useState(false);
  const [assignedToOpen, setAssignedToOpen] = useState(false);
  const [usersOpen, setUsersOpen] = useState(false);
  const [calendarInboxOpen, setCalendarInboxOpen] = useState(false);
  const calendarAutoOpenedRef = useRef(false);
  const [allowedUserEmails, setAllowedUserEmails] = useState<string[]>([]);
  const [allowedUsersReady, setAllowedUsersReady] = useState(false);
  const [allowedUsersLoadError, setAllowedUsersLoadError] = useState(false);
  const [assignedOptions, setAssignedOptions] = useState<AssignedOption[]>(DEFAULT_ASSIGNED_OPTIONS);
  const [changelog, setChangelog] = useState<ChangelogEntry[]>([]);
  const [changelogError, setChangelogError] = useState<string | null>(null);
  /** Set when Firestore rejects a changelog write (timeline still updates). */
  const [changelogWriteWarning, setChangelogWriteWarning] = useState<string | null>(null);
  const [dataLoadError, setDataLoadError] = useState<string | null>(null);
  const [dataLoadErrorDetail, setDataLoadErrorDetail] = useState<string | null>(null);
  const [authTokenDiag, setAuthTokenDiag] = useState<string | null>(null);
  const [clientHostname, setClientHostname] = useState("");
  const [projectsServerSynced, setProjectsServerSynced] = useState(false);
  const [historyTestStatus, setHistoryTestStatus] = useState<string | null>(null);
  const DEFAULT_TITLE = "Real Estate Gantt Scheduler";
  const [appTitle, setAppTitle] = useState(DEFAULT_TITLE);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const titleInputRef = useRef<HTMLInputElement>(null);
  /** While deleting, Firestore snapshots can replay stale cache; filter these ids out until the write settles. */
  const deletingProjectIdsRef = useRef<Set<string>>(new Set());
  /** True once a listener delivered project rows (usually from local cache before server sync). */
  const hasLocalProjectsRef = useRef(false);
  const firestoreServerOkRef = useRef(false);
  const router = useRouter();

  useEffect(() => {
    if (typeof window !== "undefined") setClientHostname(window.location.hostname);
  }, []);

  useEffect(() => {
    const saved = localStorage.getItem("app-title");
    if (saved) setAppTitle(saved);
  }, []);

  useEffect(() => {
    const onChangelogWriteFail = (e: Event) => {
      const ce = e as CustomEvent<{ message?: string; code?: string; action?: string }>;
      const { message = "Unknown error", code, action } = ce.detail ?? {};
      const parts = [code, action, message].filter((p): p is string => Boolean(p && String(p).trim()));
      setChangelogWriteWarning(parts.join(" · "));
    };
    window.addEventListener("scheduler-changelog-error", onChangelogWriteFail);
    return () => window.removeEventListener("scheduler-changelog-error", onChangelogWriteFail);
  }, []);

  useEffect(() => {
    if (editingTitle) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }
  }, [editingTitle]);

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    let cancelled = false;

    (async () => {
      try {
        const user = await waitForSignedInSession();
        if (cancelled) return;
        if (!user) {
          router.replace("/login");
          return;
        }
        setAuthReady(true);
        setUserId(user.uid);
        setUserEmail(user.email ?? "");
      } catch (e) {
        console.error(e);
        if (!cancelled) router.replace("/login");
        return;
      }

      unsubscribe = subscribeToAuth((user) => {
        if (!user) {
          setAuthReady(false);
          setUserId("");
          setUserEmail("");
          router.replace("/login");
          return;
        }
        setUserId(user.uid);
        setUserEmail(user.email ?? "");
      });
    })();

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [router]);

  useEffect(() => {
    if (!authReady || !userId) return;
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    void (async () => {
      const user = await waitForSignedInSession();
      if (cancelled || !user) return;

      setProjectsServerSynced(false);
      hasLocalProjectsRef.current = false;

      const probe = await probeFirestoreServerRead();
      if (cancelled) return;
      const diag = await getAuthTokenDiagnostics();
      if (diag) {
        setAuthTokenDiag(
          diag.audiencesMatch
            ? `token aud=${diag.tokenAudience} (matches app)`
            : `token aud=${diag.tokenAudience} but app project=${diag.configuredProjectId} — Vercel env vars may be wrong; redeploy after fixing`,
        );
      }

      if (!probe.ok && probe.restOk && !probe.sdkOk) {
        await resetFirestoreClient();
        const retry = await probeFirestoreServerRead();
        if (!cancelled && retry.ok) {
          firestoreServerOkRef.current = true;
          setProjectsServerSynced(true);
          setDataLoadError(null);
          setDataLoadErrorDetail(null);
          setAuthTokenDiag((prev) => `${prev ?? ""} · reset fixed sdk`.trim());
        } else if (!cancelled) {
          firestoreServerOkRef.current = false;
          setDataLoadError("server-sync-blocked");
          setDataLoadErrorDetail(retry.detail || probe.detail);
          setProjectsServerSynced(true);
        }
      } else {
        firestoreServerOkRef.current = probe.ok;
        if (probe.ok) {
          setProjectsServerSynced(true);
          setDataLoadError(null);
          setDataLoadErrorDetail(null);
        } else if (/permission-denied|unauthenticated/i.test(probe.detail)) {
          setDataLoadError(probe.restOk ? "server-sync-blocked" : "permission-denied");
          setDataLoadErrorDetail(probe.detail);
          setProjectsServerSynced(true);
        } else {
          setDataLoadError(probe.detail);
          setDataLoadErrorDetail(probe.detail);
          setProjectsServerSynced(true);
        }
      }

      if (cancelled) return;

      unsubscribe = subscribeToProjects(
        (incoming, fromCache) => {
          if (incoming.length > 0) hasLocalProjectsRef.current = true;
          setProjects(incoming.filter((p) => !deletingProjectIdsRef.current.has(p.id)));
          if (!fromCache) {
            setProjectsServerSynced(true);
            firestoreServerOkRef.current = true;
            setDataLoadError(null);
            setDataLoadErrorDetail(null);
          } else if (hasLocalProjectsRef.current && !firestoreServerOkRef.current) {
            setDataLoadError("server-sync-blocked");
          }
        },
        (err) => {
          console.error("[page] projects subscription error:", err);
          if (firestoreServerOkRef.current) return;
          setProjectsServerSynced(true);
          const detail = formatFirestoreError(err);
          if (isFirestorePermissionError(err)) {
            if (hasLocalProjectsRef.current) {
              setDataLoadError("server-sync-blocked");
            } else {
              setDataLoadError("permission-denied");
            }
            setDataLoadErrorDetail(detail);
          } else {
            setDataLoadError(err.message || "Failed to load projects.");
            setDataLoadErrorDetail(detail);
          }
        },
      );
    })();

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [authReady, userId]);

  useEffect(() => {
    if (!authReady || !userId) return;
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    void (async () => {
      const user = await waitForSignedInSession();
      if (cancelled || !user) return;

      unsubscribe = subscribeToAllTasks(
        (incoming) => {
          setAllTasks(incoming.filter((t) => !deletingProjectIdsRef.current.has(t.projectId)));
        },
        (err) => {
          console.error("[page] tasks subscription error:", err);
          if (firestoreServerOkRef.current) return;
          const detail = formatFirestoreError(err);
          if (isFirestorePermissionError(err)) {
            if (hasLocalProjectsRef.current) {
              setDataLoadError("server-sync-blocked");
            } else {
              setDataLoadError("permission-denied");
            }
            setDataLoadErrorDetail(detail);
          } else {
            setDataLoadError((prev) => prev ?? (err.message || "Failed to load tasks."));
            setDataLoadErrorDetail((prev) => prev ?? detail);
          }
        },
      );
    })();

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [authReady, userId]);

  useEffect(() => {
    if (!authReady || !userId) {
      setChangelogError(null);
      return;
    }
    const unsubscribe = subscribeToChangelog(
      (entries) => {
        setChangelog(entries);
        setChangelogError(null);
      },
      {
        onError: (e) => {
          setChangelogError(e.message);
        },
      },
    );
    return () => unsubscribe();
  }, [authReady, userId]);

  useEffect(() => {
    if (!historyOpen || !authReady || !userId) return;
    let cancelled = false;
    void (async () => {
      try {
        const entries = await fetchChangelogFromServer();
        if (!cancelled) {
          setChangelog(entries);
          setChangelogError(null);
        }
      } catch (e) {
        if (!cancelled) {
          setChangelogError(e instanceof Error ? e.message : String(e));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [historyOpen, authReady, userId]);

  useEffect(() => {
    if (!authReady || !userId) return;
    const unsubscribe = subscribeToAssignedOptions(setAssignedOptions);
    return () => unsubscribe();
  }, [authReady, userId]);

  useEffect(() => {
    if (!authReady || !userId) return;
    const unsubscribe = subscribeToMyMilestoneStars(userId, setMyStars);
    return () => {
      unsubscribe();
      setMyStars({});
    };
  }, [authReady, userId]);

  // Tasks as this user sees them: their own star choice wins over the shared default.
  const tasksWithMyStars = useMemo(
    () =>
      allTasks.map((t) =>
        myStars[t.id] && myStars[t.id] !== t.milestoneImportance ? { ...t, milestoneImportance: myStars[t.id] } : t,
      ),
    [allTasks, myStars],
  );

  useEffect(() => {
    if (!authReady || !userId) {
      setAllowedUserEmails([]);
      setAllowedUsersReady(false);
      setAllowedUsersLoadError(false);
      return;
    }
    setAllowedUsersReady(false);
    setAllowedUsersLoadError(false);
    const unsubscribe = subscribeToAllowedUsers(
      (emails) => {
        setAllowedUserEmails(emails);
        setAllowedUsersReady(true);
      },
      (err) => {
        // Firestore rules deny reading the list to accounts that are not on it.
        if (isPermissionDeniedError(err)) {
          setAllowedUserEmails([]);
        } else {
          setAllowedUsersLoadError(true);
        }
        setAllowedUsersReady(true);
      },
    );
    return () => unsubscribe();
  }, [authReady, userId]);

  useEffect(() => {
    if (!authReady || !userId || !userEmail) return;
    // Owners never need the Firestore allowlist document.
    if (isEmailAllowlistedWithoutFirestore(userEmail)) return;
    if (!allowedUsersReady) return;
    if (isEmailAllowlisted(userEmail, allowedUserEmails)) return;
    if (allowedUsersLoadError) {
      void (async () => {
        await logout();
        router.replace("/login");
      })();
      return;
    }
    void (async () => {
      await logout();
      router.replace("/login?denied=1");
    })();
  }, [authReady, userId, userEmail, allowedUsersReady, allowedUserEmails, allowedUsersLoadError, router]);

  const actor = useMemo(() => ({ userId, userEmail }), [userId, userEmail]);

  useAutoBackup(projects, allTasks, changelog, authReady);

  const { pendingEvents, isLoading: calendarLoading, dismissEvent, refetch: refetchCalendar } =
    useCalendarInbox(allTasks, authReady ? userId : "");

  // Auto-open the inbox once per session when pending events arrive
  useEffect(() => {
    if (!calendarAutoOpenedRef.current && pendingEvents.length > 0) {
      calendarAutoOpenedRef.current = true;
      let alreadyOpened = false;
      try {
        alreadyOpened = sessionStorage.getItem("calendarInbox_autoOpened") === "1";
        sessionStorage.setItem("calendarInbox_autoOpened", "1");
      } catch {
        // Storage blocked: fall back to once per page load.
      }
      if (!alreadyOpened) setCalendarInboxOpen(true);
    }
  }, [pendingEvents.length]);

  async function handleAddCalendarTask(
    projectId: string,
    input: {
      title: string;
      type: import("@/types/scheduler").TaskType;
      startDate?: string;
      dueDate: string;
      notes?: string;
      assignedTo?: string[];
      googleCalendarEventId: string;
    },
  ) {
    const sortOrder = allTasks.filter((t) => t.projectId === projectId).length;
    const projectName = projects.find((p) => p.id === projectId)?.name ?? "";
    await createTask(
      projectId,
      {
        title: input.title,
        type: input.type,
        startDate: input.startDate,
        dueDate: input.dueDate,
        notes: input.notes,
        assignedTo: input.assignedTo && input.assignedTo.length > 0 ? input.assignedTo : undefined,
        googleCalendarEventId: input.googleCalendarEventId,
      },
      sortOrder,
      { ...actor, projectName },
    );
  }

  async function handleAddProject(input: ProjectInput) {
    await createProject(userId, input, userEmail);
  }

  async function handleDeleteProject(projectId: string) {
    const project = projects.find((p) => p.id === projectId);
    if (!project) return;
    const tasks = allTasks.filter((t) => t.projectId === projectId);

    deletingProjectIdsRef.current.add(projectId);
    setProjects((prev) => prev.filter((p) => p.id !== projectId));
    setAllTasks((prev) => prev.filter((t) => t.projectId !== projectId));

    try {
      await deleteProjectAndTasks(projectId, actor, { project, tasks });
      window.setTimeout(() => {
        deletingProjectIdsRef.current.delete(projectId);
      }, 2500);
    } catch (err) {
      deletingProjectIdsRef.current.delete(projectId);
      setProjects((prev) => {
        if (prev.some((p) => p.id === projectId)) return prev;
        return [...prev, project].sort(
          (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
        );
      });
      setAllTasks((prev) => [...prev, ...tasks]);
      throw err;
    }
  }

  async function handleAddTaskForProject(
    projectId: string,
    input: {
      title: string;
      startDate?: string;
      dueDate?: string;
      notes?: string;
      assignedTo?: string[];
      dependency?: import("@/types/scheduler").TaskDependency;
      milestoneImportance?: import("@/types/scheduler").MilestoneImportance;
    },
  ) {
    const date = input.startDate || input.dueDate || dayjs().format("YYYY-MM-DD");
    const sortOrder = allTasks.filter((t) => t.projectId === projectId).length;
    const projectName = projects.find((p) => p.id === projectId)?.name ?? "";
    const startDate = input.startDate || date;
    const dueDate = input.dueDate || date;
    await createTask(
      projectId,
      {
        title: input.title,
        type: "task",
        startDate,
        dueDate,
        notes: input.notes,
        assignedTo: input.assignedTo && input.assignedTo.length > 0 ? input.assignedTo : undefined,
        dependency: input.dependency,
        milestoneImportance: input.milestoneImportance,
      },
      sortOrder,
      { ...actor, projectName },
    );
  }

  async function handleUpdateTaskDates(taskId: string, startDate?: string, dueDate?: string) {
    const t = allTasks.find((x) => x.id === taskId);

    // Write history FIRST — updateTaskDates calls getDoc which can hang when the
    // Firestore server is unreachable, and that would block changelog writes forever.
    if (t) {
      const projectName = projects.find((p) => p.id === t.projectId)?.name ?? "";
      try {
        await logTimelineChangeFromClient({
          actor,
          action: "update_task",
          entityType: "task",
          entityId: taskId,
          projectName,
          description: `Updated dates on "${t.title}"`,
          before: { startDate: t.startDate, dueDate: t.dueDate },
          after: {
            startDate: startDate !== undefined ? startDate : t.startDate,
            dueDate: dueDate !== undefined ? dueDate : t.dueDate,
          },
        });
      } catch (e) {
        console.error("[Changelog] timeline date log failed:", e);
      }
    }

    let parentTask: { startDate?: string; dueDate?: string } | undefined;
    if (t?.dependency?.dependsOnTaskId) {
      const p = allTasks.find((x) => x.id === t.dependency!.dependsOnTaskId);
      if (p) parentTask = { startDate: p.startDate, dueDate: p.dueDate };
    }

    await updateTaskDates(taskId, startDate, dueDate, actor, {
      projectId: t?.projectId,
      dependency: t?.dependency,
      parentTask,
      oldStartDate: t?.startDate,
      oldDueDate: t?.dueDate,
    });
  }

  async function handleUpdateTask(
    taskId: string,
    fields: Partial<
      Pick<ProjectTask, "title" | "startDate" | "dueDate" | "notes" | "assignedTo" | "status" | "milestoneImportance">
    >,
  ) {
    // Star choice is personal: save it to this user's prefs, not the shared task.
    const { milestoneImportance, ...taskFields } = fields;
    if (milestoneImportance) {
      const current = myStars[taskId] ?? allTasks.find((x) => x.id === taskId)?.milestoneImportance ?? "major";
      if (milestoneImportance !== current) await handleToggleMilestone(taskId, milestoneImportance);
    }
    fields = taskFields;
    if (Object.keys(fields).length === 0) return;

    // Optimistic update so the edit shows immediately.
    setAllTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, ...fields } : t)));

    const t = allTasks.find((x) => x.id === taskId);

    // Write history FIRST (same reason as handleUpdateTaskDates).
    if (t) {
      const merged = { ...t, ...fields };
      const projectName = projects.find((p) => p.id === merged.projectId)?.name ?? "";
      try {
        await logTimelineChangeFromClient({
          actor,
          action: "update_task",
          entityType: "task",
          entityId: taskId,
          projectName,
          description: `Updated "${merged.title}"`,
          before: {
            title: t.title,
            startDate: t.startDate,
            dueDate: t.dueDate,
            notes: t.notes,
            assignedTo: t.assignedTo,
            status: t.status,
          },
          after: { ...fields },
        });
      } catch (e) {
        console.error("[Changelog] timeline field log failed:", e);
      }
    }

    await updateTask(taskId, fields, undefined, { projectId: t?.projectId });
  }

  /** Sets this user's own star for a task; other people's view is unchanged. */
  async function handleToggleMilestone(taskId: string, importance: MilestoneImportance) {
    const previous = myStars[taskId];
    // Optimistic update — show change immediately before Firestore round-trip.
    setMyStars((prev) => ({ ...prev, [taskId]: importance }));
    try {
      await setMyMilestoneStar(userId, taskId, importance);
    } catch (err) {
      // Revert optimistic update on failure.
      setMyStars((prev) => {
        const next = { ...prev };
        if (previous) next[taskId] = previous;
        else delete next[taskId];
        return next;
      });
      throw err;
    }
  }

  async function handleDeleteTask(taskId: string) {
    const t = allTasks.find((x) => x.id === taskId);
    const projectName = t ? (projects.find((p) => p.id === t.projectId)?.name ?? "") : undefined;
    await deleteTask(taskId, actor, {
      projectId: t?.projectId,
      taskTitle: t?.title,
      projectName,
      task: t,
    });
  }

  async function handleRevertChange(entry: ChangelogEntry) {
    await revertChange(entry, actor);
  }

  async function handleSignOut() {
    await logout();
    router.replace("/login");
  }

  async function handleBulkUpload(rows: BulkImportCsvRow[]) {
    if (!userId) {
      throw new Error("You must be signed in.");
    }

    let createdProjects = 0;
    let createdTasks = 0;
    const projectIdByKey = new Map<string, string>();
    const taskCountByProjectId = new Map<string, number>();
    const projectKeyOf = (row: BulkImportCsvRow) =>
      [row.projectName.trim(), row.address?.trim() ?? "", row.contractStart ?? "", row.contractEnd ?? ""].join("|");

    // Check every depends_on points at a task in the same project before writing anything.
    const titlesByProjectKey = new Map<string, Set<string>>();
    for (const row of rows) {
      if (!row.taskTitle?.trim()) continue;
      const k = projectKeyOf(row);
      if (!titlesByProjectKey.has(k)) titlesByProjectKey.set(k, new Set());
      titlesByProjectKey.get(k)!.add(row.taskTitle.trim());
    }
    for (const row of rows) {
      if (!row.dependsOn) continue;
      if (!titlesByProjectKey.get(projectKeyOf(row))?.has(row.dependsOn.taskTitle)) {
        throw new Error(
          `Task "${row.taskTitle}" depends on "${row.dependsOn.taskTitle}", which is not a task in project "${row.projectName}".`,
        );
      }
    }

    // projectKey|title -> new task id (first match wins when titles repeat)
    const taskIdByProjectTitle = new Map<string, string>();
    const pendingLinks: { taskId: string; projectKey: string; dependsOn: NonNullable<BulkImportCsvRow["dependsOn"]> }[] = [];

    for (const row of rows) {
      const key = projectKeyOf(row);

      let projectId = projectIdByKey.get(key);
      if (!projectId) {
        projectId = await createProject(userId, {
          name: row.projectName.trim(),
          address: row.address?.trim() ?? "",
          contractStart: row.contractStart || undefined,
          contractEnd: row.contractEnd || undefined,
        }, userEmail);
        projectIdByKey.set(key, projectId);
        taskCountByProjectId.set(projectId, 0);
        createdProjects += 1;
      }

      if (!row.taskTitle?.trim()) continue;

      const rawStart = row.taskStartDate?.trim();
      const rawDue = row.taskDueDate?.trim();
      if (!rawDue && !rawStart) continue;

      const taskType: TaskType = row.taskType ?? "task";
      const dueDate = rawDue || rawStart!;
      let startDate: string | undefined;
      if (rawStart && rawDue) {
        if (rawStart < rawDue) {
          startDate = rawStart;
        } else if (rawStart === rawDue) {
          startDate = taskType === "task" ? rawStart : undefined;
        }
      }

      const assignedTo: AssignedTo[] | undefined = row.assignedTo && row.assignedTo.length > 0 ? row.assignedTo : undefined;
      const sortOrder = taskCountByProjectId.get(projectId) ?? 0;
      const projectName = row.projectName.trim();
      const title = row.taskTitle.trim();
      const taskId = await createTask(
        projectId,
        {
          title,
          type: taskType,
          milestoneImportance: taskType === "milestone" ? row.milestoneImportance : undefined,
          startDate,
          dueDate,
          notes: row.taskNotes?.trim() || undefined,
          assignedTo,
        },
        sortOrder,
        { ...actor, projectName },
        row.status,
      );
      const titleKey = `${key}|${title}`;
      if (!taskIdByProjectTitle.has(titleKey)) taskIdByProjectTitle.set(titleKey, taskId);
      if (row.dependsOn) pendingLinks.push({ taskId, projectKey: key, dependsOn: row.dependsOn });
      taskCountByProjectId.set(projectId, sortOrder + 1);
      createdTasks += 1;
    }

    const links: { taskId: string; dependency: TaskDependency }[] = [];
    for (const link of pendingLinks) {
      const parentId = taskIdByProjectTitle.get(`${link.projectKey}|${link.dependsOn.taskTitle}`);
      if (!parentId || parentId === link.taskId) continue;
      links.push({
        taskId: link.taskId,
        dependency: { dependsOnTaskId: parentId, type: link.dependsOn.type, offsetDays: link.dependsOn.offsetDays },
      });
    }
    if (links.length > 0) await setTaskDependencies(links);

    return { createdProjects, createdTasks };
  }

  async function handleSeedSample() {
    if (!userId) return;
    const seedActor = { ...actor, projectName: "3217 Rowena Ave" };
    const projectId = await createProject(userId, {
      name: "3217 Rowena Ave",
      address: "3217 Rowena Ave",
      contractStart: "2026-03-13",
      contractEnd: "2027-01-01",
    }, userEmail);
    await createTask(projectId, { title: "Pre-Application due", type: "milestone", dueDate: "2026-05-01" }, 0, seedActor);
    await createTask(projectId, { title: "Full Application due", type: "milestone", dueDate: "2026-05-15" }, 1, seedActor);
    await createTask(projectId, { title: "Under Contract", type: "task", startDate: "2026-03-13", dueDate: "2027-01-01" }, 2, seedActor);
    await createTask(projectId, { title: "Meeting with NCHFA", type: "milestone", dueDate: "2026-06-01" }, 3, seedActor);
  }

  const allowlistGatePending =
    !isEmailAllowlistedWithoutFirestore(userEmail) &&
    !allowedUsersReady;

  const firestoreAccessHelp = clientHostname ? (
    <div className="mt-2 rounded border border-current/15 bg-black/[0.03] px-2 py-1.5 text-xs">
      <p className="font-medium">Diagnostics</p>
      <p className="mt-1 opacity-90">
        Your login token targets the right Firebase project. If the detail line below shows{" "}
        <span className="font-mono">rest ok</span> but <span className="font-mono">sdk failed</span>, the app will
        auto-reset its local Firestore cache (frozen-col-v20). If both fail, open Firebase → Firestore → Rules →
        Rules Playground and test a <span className="font-mono">get /projects</span> read while signed in as your email.
      </p>
    </div>
  ) : null;

  if (!authReady || !userId || allowlistGatePending) {
    return <main className="p-8 text-sm text-zinc-600">Loading...</main>;
  }

  return (
    <main className="min-h-screen bg-zinc-100 p-4">
      <header className="mb-4 flex items-center justify-between rounded-lg border border-zinc-200 bg-white p-3">
        <div>
          {editingTitle ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const value = titleDraft.trim() || DEFAULT_TITLE;
                setAppTitle(value);
                localStorage.setItem("app-title", value);
                setEditingTitle(false);
              }}
              className="flex items-center gap-2"
            >
              <input
                ref={titleInputRef}
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => {
                  const value = titleDraft.trim() || DEFAULT_TITLE;
                  setAppTitle(value);
                  localStorage.setItem("app-title", value);
                  setEditingTitle(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setEditingTitle(false);
                  }
                }}
                className="rounded border border-zinc-300 px-2 py-0.5 text-xl font-bold text-zinc-900 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
              />
            </form>
          ) : (
            <button
              type="button"
              onClick={() => {
                setTitleDraft(appTitle);
                setEditingTitle(true);
              }}
              className="group flex items-center gap-1.5 rounded px-1 -ml-1 transition-colors hover:bg-zinc-50"
              title="Click to edit title"
            >
              <h1 className="text-xl font-bold text-zinc-900">{appTitle}</h1>
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor" className="h-3.5 w-3.5 text-zinc-400 opacity-0 transition-opacity group-hover:opacity-100">
                <path d="M13.488 2.513a1.75 1.75 0 0 0-2.475 0L6.75 6.774a2.75 2.75 0 0 0-.596.892l-.848 2.047a.75.75 0 0 0 .98.98l2.047-.848a2.75 2.75 0 0 0 .892-.596l4.261-4.262a1.75 1.75 0 0 0 0-2.474Z" />
                <path d="M4.75 3.5c-.69 0-1.25.56-1.25 1.25v6.5c0 .69.56 1.25 1.25 1.25h6.5c.69 0 1.25-.56 1.25-1.25V9A.75.75 0 0 1 14 9v2.25A2.75 2.75 0 0 1 11.25 14h-6.5A2.75 2.75 0 0 1 2 11.25v-6.5A2.75 2.75 0 0 1 4.75 2H7a.75.75 0 0 1 0 1.5H4.75Z" />
              </svg>
            </button>
          )}
          <p className="text-sm text-zinc-600">{userEmail}</p>
          <p className="text-xs text-zinc-400">
            Version: {APP_VERSION}
            {getFirebaseProjectId() ? ` · Firebase: ${getFirebaseProjectId()}` : null}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* Calendar Inbox button */}
          <button
            type="button"
            onClick={() => setCalendarInboxOpen((prev) => !prev)}
            className={`relative flex items-center gap-1.5 rounded px-3 py-1 text-sm font-medium transition-colors ${
              calendarInboxOpen
                ? "bg-blue-600 text-white"
                : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
            }`}
            title="Calendar Inbox"
          >
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-4 w-4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5" />
            </svg>
            Calendar
            {pendingEvents.length > 0 && (
              <span className={`absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold ${calendarInboxOpen ? "bg-white text-blue-600" : "bg-blue-600 text-white"}`}>
                {pendingEvents.length > 9 ? "9+" : pendingEvents.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setHistoryOpen((prev) => !prev)}
            className={`flex items-center gap-1.5 rounded px-3 py-1 text-sm font-medium transition-colors ${
              historyOpen
                ? "bg-blue-600 text-white"
                : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
            }`}
          >
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-4 w-4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
            </svg>
            History
          </button>
          <CsvBulkUpload onBulkUpload={handleBulkUpload} />
          <button
            type="button"
            onClick={() => setUsersOpen((prev) => !prev)}
            className={`flex items-center gap-1.5 rounded px-3 py-1 text-sm font-medium transition-colors ${
              usersOpen
                ? "bg-blue-600 text-white"
                : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
            }`}
          >
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-4 w-4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M18 7.5v3m0 0v3m0-3h3m-3 0h-3m-2.25-4.125a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0ZM3 19.235v-.11a6.375 6.375 0 0 1 12.75 0v.109A12.318 12.318 0 0 1 9.374 21c-2.331 0-4.512-.645-6.374-1.766Z" />
            </svg>
            Users
          </button>
          <button
            type="button"
            onClick={() => setAssignedToOpen((prev) => !prev)}
            className={`flex items-center gap-1.5 rounded px-3 py-1 text-sm font-medium transition-colors ${
              assignedToOpen
                ? "bg-blue-600 text-white"
                : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
            }`}
          >
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-4 w-4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 0 0 2.625.372 9.337 9.337 0 0 0 4.121-.952 4.125 4.125 0 0 0-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 0 1 8.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0 1 11.964-3.07M12 6.375a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0Zm8.25 2.25a2.625 2.625 0 1 1-5.25 0 2.625 2.625 0 0 1 5.25 0Z" />
            </svg>
            Assigned To
          </button>
          <button
            type="button"
            onClick={handleSignOut}
            className="rounded bg-zinc-800 px-3 py-1 text-sm text-white"
          >
            Sign Out
          </button>
        </div>
      </header>

      {changelogWriteWarning && (
        <div
          className="mb-3 flex items-start justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950"
          role="status"
        >
          <p className="min-w-0">
            <span className="font-medium">History is not recording:</span>{" "}
            <span className="break-words opacity-95">{changelogWriteWarning}</span>
            {/permission|insufficient/i.test(changelogWriteWarning) && (
              <span className="mt-1 block text-xs text-amber-900/90">
                In Firebase → Firestore → Rules, ensure signed-in users can <code className="rounded bg-amber-100/80 px-1">create</code> documents
                in the <code className="rounded bg-amber-100/80 px-1">changelog</code> collection (see{" "}
                <code className="rounded bg-amber-100/80 px-1">firestore.rules</code> in this repo).
              </span>
            )}
          </p>
          <button
            type="button"
            onClick={() => setChangelogWriteWarning(null)}
            className="shrink-0 rounded px-2 py-1 text-xs font-medium text-amber-900 underline decoration-amber-600/50 hover:bg-amber-100/80"
          >
            Dismiss
          </button>
        </div>
      )}

      {dataLoadError && (
        <div
          className={`mb-3 flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-sm ${
            dataLoadError === "server-sync-blocked"
              ? "border-amber-200 bg-amber-50 text-amber-950"
              : "border-red-200 bg-red-50 text-red-900"
          }`}
        >
          <div className="min-w-0">
            {dataLoadError === "server-sync-blocked" ? (
              <>
                <p className="font-medium">Showing saved data — server sync is blocked.</p>
                <p className="mt-1 text-xs text-amber-900">
                  You are signed in (uid below) and old data loaded from this browser, but Firestore
                  rejected a live server read. Rules and App Check are not the problem.
                </p>
                {firestoreAccessHelp}
                <p className="mt-2 text-xs text-amber-900">
                  Also confirm Vercel <span className="font-mono">NEXT_PUBLIC_FIREBASE_*</span> values match
                  Firebase → Project settings → Your apps → TPC Gantt, and your hostname is in Firebase →
                  Authentication → Authorized domains.
                </p>
                {authTokenDiag && (
                  <p className="mt-2 font-mono text-[11px] text-amber-950/90 break-words">{authTokenDiag}</p>
                )}
                {dataLoadErrorDetail && (
                  <p className="mt-2 font-mono text-[11px] text-amber-950/90 break-words">
                    {dataLoadErrorDetail} · project={getFirebaseProjectId() || "?"} · uid={userId}
                  </p>
                )}
              </>
            ) : dataLoadError === "permission-denied" ? (
              <>
                <p className="font-medium">Signed in, but Firestore would not load data.</p>
                {firestoreAccessHelp}
                {authTokenDiag && (
                  <p className="mt-2 font-mono text-[11px] text-red-900/90 break-words">{authTokenDiag}</p>
                )}
                {dataLoadErrorDetail && (
                  <p className="mt-2 font-mono text-[11px] text-red-900/90 break-words">
                    {dataLoadErrorDetail} · project={getFirebaseProjectId() || "?"} · uid={userId}
                  </p>
                )}
              </>
            ) : (
              <>
                <p className="font-medium">Could not load projects or tasks.</p>
                <p className="mt-1 break-words text-xs text-red-800">{dataLoadError}</p>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setDataLoadError(null);
              setDataLoadErrorDetail(null);
            }}
            className={`shrink-0 rounded px-2 py-1 text-xs font-medium underline decoration-600/50 hover:bg-black/5 ${
              dataLoadError === "server-sync-blocked" ? "text-amber-950" : "text-red-900"
            }`}
          >
            Dismiss
          </button>
        </div>
      )}

      <section className="min-w-0 space-y-3">
          {dataLoadError === null && !projectsServerSynced && projects.length === 0 && (
            <div className="rounded-lg border border-zinc-200 bg-white p-3 flex items-center gap-2 text-sm text-zinc-500">
              <svg className="h-4 w-4 animate-spin text-zinc-400" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
              </svg>
              Loading projects…
            </div>
          )}
          {dataLoadError === null && projectsServerSynced && projects.length === 0 && (
            <div className="rounded-lg border border-zinc-200 bg-white p-3">
              <h2 className="text-lg font-semibold text-zinc-900">No projects yet</h2>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm text-zinc-500">
                  Create a project with <span className="font-medium text-zinc-700">+ Project</span> above the timeline, or seed an example.
                </p>
                <button
                  type="button"
                  onClick={handleSeedSample}
                  className="rounded bg-blue-600 px-2 py-1 text-xs text-white"
                >
                  Seed Example Project
                </button>
              </div>
            </div>
          )}

          <GanttScheduler
            projects={projects}
            tasks={tasksWithMyStars}
            assignedOptions={assignedOptions}
            onAddProject={handleAddProject}
            onDeleteProject={handleDeleteProject}
            onUpdateTaskDates={handleUpdateTaskDates}
            onUpdateTask={handleUpdateTask}
            onToggleMilestone={handleToggleMilestone}
            onDeleteTask={handleDeleteTask}
            onAddTask={handleAddTaskForProject}
          />
      </section>

      {historyOpen && (
        <div className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col border-l border-zinc-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3">
          <h2 className="text-lg font-semibold text-zinc-900">History Log</h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const csv = buildCsvContent(projects, allTasks);
                const today = dayjs().format("YYYY-MM-DD");
                downloadCsv(csv, `TPC Project Tracker ${today}.csv`);
              }}
              className="flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 border border-zinc-200"
              title="Download full CSV backup now"
            >
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-3.5 w-3.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
              </svg>
              Download CSV
            </button>
            <button
              type="button"
              onClick={() => setHistoryOpen(false)}
              className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-700"
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="h-5 w-5">
                <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
              </svg>
            </button>
          </div>
        </div>
          <div className="flex-1 overflow-y-auto p-3">
            <div className="mb-3 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setHistoryTestStatus("Testing...");
                  void (async () => {
                    try {
                      await writeTestChangelogEntry(actor);
                      const entries = await fetchChangelogFromServer();
                      setChangelog(entries);
                      setHistoryTestStatus("Test write succeeded (history should start working).");
                    } catch (e) {
                      const msg = e instanceof Error ? e.message : String(e);
                      setHistoryTestStatus(`Test write failed: ${msg}`);
                    }
                  })();
                }}
                className="rounded bg-zinc-100 px-2 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-200"
              >
                Test history write
              </button>
              {historyTestStatus && (
                <span className="min-w-0 truncate text-xs text-zinc-500" title={historyTestStatus}>
                  {historyTestStatus}
                </span>
              )}
            </div>
            {changelogWriteWarning && (
              <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                <p className="font-medium">History writes are failing</p>
                <p className="mt-1 break-words opacity-90">{changelogWriteWarning}</p>
              </div>
            )}
            {changelogError && (
              <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                <p className="font-medium">Could not load history</p>
                <p className="mt-1 break-words opacity-90">{changelogError}</p>
                <p className="mt-2 text-[11px] text-red-700">
                  If this mentions missing permissions, deploy{" "}
                  <code className="rounded bg-red-100 px-1">firestore.rules</code> from this repo in the Firebase
                  console or CLI so signed-in users can read and write the{" "}
                  <code className="rounded bg-red-100 px-1">changelog</code> collection.
                </p>
              </div>
            )}
            <HistoryLog entries={changelog} onRevert={handleRevertChange} />
          </div>
        </div>
      )}

      {usersOpen && (
        <div className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col border-l border-zinc-200 bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3">
            <h2 className="text-lg font-semibold text-zinc-900">Google sign-in users</h2>
            <button
              type="button"
              onClick={() => setUsersOpen(false)}
              className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-700"
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="h-5 w-5">
                <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
              </svg>
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4">
            <UserManager emails={allowedUserEmails} onSave={saveAllowedUsers} currentUserEmail={userEmail} />
          </div>
        </div>
      )}

      {assignedToOpen && (
        <div className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col border-l border-zinc-200 bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3">
            <h2 className="text-lg font-semibold text-zinc-900">Assigned To Options</h2>
            <button
              type="button"
              onClick={() => setAssignedToOpen(false)}
              className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-700"
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="h-5 w-5">
                <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
              </svg>
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4">
            <AssignedToManager
              options={assignedOptions}
              onSave={saveAssignedOptions}
            />
          </div>
        </div>
      )}

      <CalendarEventInbox
        events={pendingEvents}
        projects={projects}
        assignedOptions={assignedOptions}
        isLoading={calendarLoading}
        isOpen={calendarInboxOpen}
        onClose={() => setCalendarInboxOpen(false)}
        onDismiss={dismissEvent}
        onAddTask={handleAddCalendarTask}
      />
    </main>
  );
}
