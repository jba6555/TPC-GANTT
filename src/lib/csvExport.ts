import type { Project, ProjectTask } from "@/types/scheduler";

/** Cells starting with these are run as formulas by Excel / Sheets. */
const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

function escapeCsvCell(value: string | number | undefined | null): string {
  let str = value === undefined || value === null ? "" : String(value);
  // Prefix a single quote so spreadsheet apps show the text instead of running it.
  if (FORMULA_TRIGGER.test(str)) str = "'" + str;
  if (str.includes(",") || str.includes('"') || str.includes("\n") || str.includes("\r")) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

const HEADERS = [
  "project_name",
  "address",
  "contract_start",
  "contract_end",
  "task_title",
  "task_type",
  "task_start",
  "task_due",
  "task_notes",
  "assigned_to",
  "milestone_importance",
  "status",
  "depends_on",
  "dependency_type",
  "dependency_offset_days",
];

/**
 * Builds a CSV string from the current projects and tasks data.
 * The column layout matches what CsvBulkUpload expects so the file can be
 * re-imported as-is. Dependencies are written as the parent task's title.
 */
export function buildCsvContent(projects: Project[], tasks: ProjectTask[]): string {
  const rows: string[] = [HEADERS.join(",")];
  const titleById = new Map(tasks.map((t) => [t.id, t.title]));

  for (const project of projects) {
    const projectCells = [
      escapeCsvCell(project.name),
      escapeCsvCell(project.address),
      escapeCsvCell(project.contractStart),
      escapeCsvCell(project.contractEnd),
    ];
    const projectTasks = tasks
      .filter((t) => t.projectId === project.id)
      .sort((a, b) => a.sortOrder - b.sortOrder);

    if (projectTasks.length === 0) {
      rows.push([...projectCells, ...Array(HEADERS.length - projectCells.length).fill("")].join(","));
      continue;
    }

    for (const task of projectTasks) {
      const dep = task.dependency;
      const parentTitle = dep ? titleById.get(dep.dependsOnTaskId) : undefined;
      rows.push(
        [
          ...projectCells,
          escapeCsvCell(task.title),
          escapeCsvCell(task.type),
          escapeCsvCell(task.startDate),
          escapeCsvCell(task.dueDate),
          escapeCsvCell(task.notes),
          escapeCsvCell(task.assignedTo ? task.assignedTo.join(",") : undefined),
          escapeCsvCell(task.milestoneImportance),
          escapeCsvCell(task.status),
          escapeCsvCell(parentTitle),
          escapeCsvCell(parentTitle ? dep?.type : undefined),
          escapeCsvCell(parentTitle ? dep?.offsetDays ?? 0 : undefined),
        ].join(","),
      );
    }
  }

  return rows.join("\r\n");
}

/** Triggers a browser file download for the given CSV string. */
export function downloadCsv(csvContent: string, filename: string): void {
  const blob = new Blob(["﻿" + csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
