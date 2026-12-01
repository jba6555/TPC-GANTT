import type {
  BulkImportCsvRow,
  MilestoneImportance,
  ProjectTask,
  TaskDependencyType,
  TaskType,
} from "@/types/scheduler";

const TASK_STATUSES: ProjectTask["status"][] = ["not_started", "in_progress", "complete"];
const DEPENDENCY_TYPES: TaskDependencyType[] = ["FS", "SS", "FF"];

function parseTaskTypeCell(raw: string | undefined): TaskType | undefined {
  if (!raw?.trim()) return undefined;
  const t = raw.trim().toLowerCase();
  if (t === "milestone" || t === "m") return "milestone";
  if (t === "task" || t === "t") return "task";
  throw new Error(`Invalid task_type "${raw.trim()}". Use milestone or task.`);
}

/** Undo the export's formula guard: `'=foo` was written for a cell whose text is `=foo`. */
function unguardCell(raw: string) {
  const v = raw.trim();
  return /^'[=+\-@\t\r]/.test(v) ? v.slice(1) : v;
}

/**
 * Split CSV text into records of cells. Handles quoted cells that contain commas,
 * doubled quotes and line breaks (CRLF or LF), a leading BOM, and blank lines.
 */
export function parseCsvRecords(csvText: string): string[][] {
  const text = csvText.replace(/^﻿/, "");
  const records: string[][] = [];
  let cells: string[] = [];
  let value = "";
  let inQuotes = false;

  const endCell = () => {
    cells.push(unguardCell(value));
    value = "";
  };
  const endRecord = () => {
    endCell();
    if (cells.some((c) => c !== "")) records.push(cells);
    cells = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          value += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        value += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      endCell();
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      endRecord();
    } else {
      value += ch;
    }
  }
  if (inQuotes) {
    throw new Error("CSV has a quoted cell that is never closed.");
  }
  endRecord();
  return records;
}

function normalizeHeader(text: string) {
  return text.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/** Parse and validate an import CSV. Throws on the first invalid row, before anything is written. */
export function parseCsvRows(csvText: string): BulkImportCsvRow[] {
  const records = parseCsvRecords(csvText);
  if (records.length < 2) {
    throw new Error("CSV must include a header row and at least one data row.");
  }

  const headerCells = records[0].map(normalizeHeader);
  const getIndex = (...aliases: string[]) =>
    headerCells.findIndex((header) => aliases.includes(header));

  const projectNameIdx = getIndex("project_name", "project", "name");
  const addressIdx = getIndex("address");
  const contractStartIdx = getIndex("contract_start", "start_contract");
  const contractEndIdx = getIndex("contract_end", "end_contract");
  const taskTitleIdx = getIndex("task_title", "task", "title");
  const taskTypeIdx = getIndex("task_type", "type");
  const taskStartIdx = getIndex("task_start", "task_start_date", "start_date");
  const taskDueIdx = getIndex("task_due", "task_due_date", "due_date");
  const notesIdx = getIndex("task_notes", "notes");
  const assignedIdx = getIndex("assigned_to", "assigned");
  const milestoneImportanceIdx = getIndex("milestone_importance", "milestone_type");
  const statusIdx = getIndex("status", "task_status");
  const dependsOnIdx = getIndex("depends_on", "depends_on_task");
  const dependencyTypeIdx = getIndex("dependency_type");
  const dependencyOffsetIdx = getIndex("dependency_offset_days", "dependency_offset");

  if (projectNameIdx < 0) {
    throw new Error("CSV is missing required column: project_name");
  }

  const cellAt = (cells: string[], idx: number) => (idx >= 0 ? cells[idx]?.trim() || undefined : undefined);

  const rows: BulkImportCsvRow[] = [];
  for (let i = 1; i < records.length; i += 1) {
    const cells = records[i];
    const rowLabel = `Row ${i + 1}`;
    const projectName = cellAt(cells, projectNameIdx) ?? "";
    if (!projectName) {
      throw new Error(`${rowLabel}: project_name is required.`);
    }

    const taskTitle = cellAt(cells, taskTitleIdx);
    const taskType = taskTypeIdx >= 0 ? parseTaskTypeCell(cells[taskTypeIdx]) : undefined;
    const taskStartDate = cellAt(cells, taskStartIdx);
    const taskDueDate = cellAt(cells, taskDueIdx);
    if (taskTitle && !taskStartDate && !taskDueDate) {
      throw new Error(`${rowLabel}: task row needs task_start and/or task_due date.`);
    }
    if (taskStartDate && taskDueDate && taskStartDate > taskDueDate) {
      throw new Error(`${rowLabel}: task_start must be on or before task_due.`);
    }

    let milestoneImportance: MilestoneImportance | undefined;
    const rawImportance = cellAt(cells, milestoneImportanceIdx)?.toLowerCase();
    if (rawImportance) {
      if (rawImportance === "major" || rawImportance === "minor") {
        milestoneImportance = rawImportance;
      } else {
        throw new Error(`${rowLabel}: milestone_importance must be "major" or "minor" when provided.`);
      }
    }

    let status: ProjectTask["status"] | undefined;
    const rawStatus = cellAt(cells, statusIdx)?.toLowerCase().replace(/[\s-]+/g, "_");
    if (rawStatus) {
      if (!TASK_STATUSES.includes(rawStatus as ProjectTask["status"])) {
        throw new Error(`${rowLabel}: status must be one of ${TASK_STATUSES.join(", ")}.`);
      }
      status = rawStatus as ProjectTask["status"];
    }

    let dependsOn: BulkImportCsvRow["dependsOn"];
    const dependsOnTitle = cellAt(cells, dependsOnIdx);
    if (dependsOnTitle) {
      const rawType = (cellAt(cells, dependencyTypeIdx) ?? "FS").toUpperCase();
      if (!DEPENDENCY_TYPES.includes(rawType as TaskDependencyType)) {
        throw new Error(`${rowLabel}: dependency_type must be FS, SS or FF.`);
      }
      const rawOffset = cellAt(cells, dependencyOffsetIdx) ?? "0";
      const offsetDays = Number(rawOffset);
      if (!Number.isInteger(offsetDays)) {
        throw new Error(`${rowLabel}: dependency_offset_days must be a whole number.`);
      }
      if (!taskTitle) {
        throw new Error(`${rowLabel}: depends_on needs a task_title on the same row.`);
      }
      dependsOn = { taskTitle: dependsOnTitle, type: rawType as TaskDependencyType, offsetDays };
    }

    const rawAssigned = cellAt(cells, assignedIdx);
    rows.push({
      projectName,
      address: cellAt(cells, addressIdx),
      contractStart: cellAt(cells, contractStartIdx),
      contractEnd: cellAt(cells, contractEndIdx),
      taskTitle,
      taskType,
      taskStartDate,
      taskDueDate,
      taskNotes: cellAt(cells, notesIdx),
      assignedTo: rawAssigned
        ? rawAssigned.split(",").map((s) => s.trim()).filter(Boolean)
        : undefined,
      milestoneImportance,
      status,
      dependsOn,
    });
  }
  return rows;
}
