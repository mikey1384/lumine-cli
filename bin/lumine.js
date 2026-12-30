#!/usr/bin/env node
import { main } from "../lib/commands.js";
import { formatAdminJsonError, isAdminJsonInvocation } from "../lib/admin.js";

try {
  // Node exits nonzero when top-level await cannot finish, instead of silently
  // treating an unfinished command with no remaining handles as exit 0.
  await main();
} catch (error) {
  if (["post", "comment"].includes(process.argv[2]) && process.argv.includes("--json")) {
    console.log(JSON.stringify({ error: error.message }));
  } else if (isAdminJsonInvocation(process.argv.slice(2))) {
    console.log(JSON.stringify(formatAdminJsonError(error)));
  } else {
    console.error(`lumine: ${error?.message || error}`);
  }
  process.exitCode = 1;
}
