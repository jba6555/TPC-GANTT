"use client";

import { useState } from "react";
import type { BulkImportCsvRow } from "@/types/scheduler";
import { parseCsvRows } from "@/lib/csvImport";

interface CsvBulkUploadProps {
  onBulkUpload: (rows: BulkImportCsvRow[]) => Promise<{ createdProjects: number; createdTasks: number }>;
}

export default function CsvBulkUpload({ onBulkUpload }: CsvBulkUploadProps) {
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadResult, setUploadResult] = useState<string | null>(null);

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setUploadError(null);
          setUploadResult(null);
          setShowUploadModal(true);
        }}
        className="flex items-center gap-1.5 rounded px-3 py-1 text-sm font-medium transition-colors bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
      >
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-4 w-4">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5" />
        </svg>
        Upload CSV
      </button>

      {showUploadModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="csv-upload-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowUploadModal(false);
          }}
        >
          <div className="w-full max-w-lg rounded-xl border border-zinc-200 bg-white p-4 shadow-lg">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h3 id="csv-upload-title" className="text-lg font-semibold text-zinc-900">
                  Bulk Upload CSV
                </h3>
                <p className="text-sm text-zinc-600">
                  Required column: project_name (one row per project or per task line).
                </p>
                <p className="text-xs text-zinc-500">
                  Project: address, contract_start, contract_end. Task (when task_title is set): task_type
                  (milestone or task; defaults to task), task_start, task_due (milestones can use task_due
                  only), task_notes, assigned_to (matches Assign labels in the app), milestone_importance
                  (major or minor), status (not_started, in_progress or complete). Dependencies: depends_on
                  (title of another task in the same project), dependency_type (FS, SS or FF; defaults to FS),
                  dependency_offset_days. A backup CSV from this app can be re-imported as-is.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowUploadModal(false)}
                className="rounded px-2 py-1 text-sm text-zinc-500 hover:bg-zinc-100"
              >
                ✕
              </button>
            </div>

            <input
              type="file"
              accept=".csv,text/csv"
              disabled={uploading}
              onChange={(e) => {
                const input = e.currentTarget;
                const file = input.files?.[0];
                if (!file) return;
                setUploadError(null);
                setUploadResult(null);
                setUploading(true);
                void file
                  .text()
                  .then((text) => parseCsvRows(text))
                  .then((rows) => onBulkUpload(rows))
                  .then((result) => {
                    setUploadResult(
                      `Imported ${result.createdProjects} project(s) and ${result.createdTasks} task(s).`,
                    );
                  })
                  .catch((err: unknown) => {
                    const message =
                      err && typeof err === "object" && "message" in err
                        ? String((err as { message?: string }).message)
                        : "";
                    setUploadError(message || "Could not import CSV.");
                    console.error(err);
                  })
                  .finally(() => {
                    setUploading(false);
                    // Clear so choosing the same file again fires onChange.
                    input.value = "";
                  });
              }}
              className="w-full rounded border border-zinc-200 p-2 text-sm"
            />

            {uploadError && <p className="mt-2 text-xs text-red-600">{uploadError}</p>}
            {uploadResult && <p className="mt-2 text-xs text-green-700">{uploadResult}</p>}
          </div>
        </div>
      )}
    </>
  );
}
