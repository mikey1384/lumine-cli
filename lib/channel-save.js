import { collectProjectLimitFindings, computeProjectFileHashes, countEffectiveLines } from "./workspace.js";
import { PROJECT_MAX_EFFECTIVE_FILE_LINES, PROJECT_EFFECTIVE_LINE_MAX_COLUMNS } from "./constants.js";

// Only codes that the save route returns before writing can request a
// corrected proposal. An unknown rejection or uncertain response ends the
// attempt, including all conflicts, permission errors and timeouts.
const corrections = new Map([
  ["build_project_preview_layout_invalid", "Use Twinkle.preview for sizing. Avoid raw window dimensions and viewport units."],
  ["build_project_sandbox_forms_invalid", "Use JavaScript-handled inputs and buttons without native form submission."],
  ["build_project_file_line_limit_exceeded", "Split the edited file, keeping existing behavior."],
  ["build_project_file_limit_exceeded", "Use fewer project files."],
  ["build_project_size_limit_exceeded", "Reduce the size of the proposed changes."],
]);
const recognized = new Set([
  ...corrections.keys(), "build_published_storage_limit_exceeded", "build_secret_detected", "build_secret_owner_only", "build_project_files_stale",
  "build_project_files_base_required", "build_project_file_path_case_collision",
  "build_project_file_path_invalid", "build_project_files_invalid_input",
  "cli_agent_paused", "cli_task_binding_inactive", "cli_task_member_inactive",
  "cli_task_founder_mismatch", "cli_task_lease_required", "cli_task_lease_invalid",
  "cli_task_lease_owner_mismatch", "cli_task_lease_expired", "cli_task_lease_inactive",
]);

export function saveErrorCode(error) {
  const code = error?.data?.code;
  return recognized.has(code) ? code : undefined;
}

export function projectBudget(projectLimits, files) {
  const nearLimit = [];
  for (const [path, text] of files) {
    const lines = countEffectiveLines(text);
    if (lines >= PROJECT_MAX_EFFECTIVE_FILE_LINES * 0.9) nearLimit.push({ path, lines });
  }
  return {
    maxLinesPerFile: PROJECT_MAX_EFFECTIVE_FILE_LINES,
    columnsPerLine: PROJECT_EFFECTIVE_LINE_MAX_COLUMNS,
    maxFilesPerProject: projectLimits?.maxFilesPerProject,
    maxProjectBytes: projectLimits?.maxProjectBytes,
    nearLimit,
  };
}

export function candidateIssues(draft, files, projectLimits) {
  const asArray = items => Array.from(items, ([path, content]) => ({ path, content }));
  const { errors } = collectProjectLimitFindings(asArray(draft), projectLimits, {
    savedFileHashes: computeProjectFileHashes(asArray(files)),
  });
  if (!errors.length) return null;
  return { problems: errors.slice(0, 3) };
}

export function rejectedProposal(error, draft) {
  const code = saveErrorCode(error);
  if (error.status !== 400 || !corrections.has(code)) return null;
  const locations = [];
  if (Array.isArray(error.data.diagnostics)) {
    for (const d of error.data.diagnostics.slice(0, 4)) {
      if (draft.has(d?.filePath) && Number.isSafeInteger(d.line) && d.line > 0) {
        locations.push({ path: d.filePath, line: d.line });
      }
    }
  }
  return { problems: [corrections.get(code)], locations };
}

// The model process is fresh on every turn. Show only a bounded window around
// the first difference from each already-screened proposal. These excerpts
// are never considered inspected source for applying a replacement.
export function proposalExcerpts(edits) {
  return edits.slice(0, 8).map(({ path, before, after }) => {
    let offset = 0;
    while (offset < before.length && before[offset] === after[offset]) offset++;
    const start = Math.max(0, offset - 160);
    const end = start + 800;
    return {
      path: path.slice(0, 256),
      before: before.slice(start, end),
      after: after.slice(start, end),
      truncated: start > 0 || before.length > end || after.length > end || path.length > 256,
    };
  });
}
