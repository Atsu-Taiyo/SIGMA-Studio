import { it } from "vitest";

// TEMPORARY: proves the Desktop job's crash record. Removed before review.
it("crashes its own test process", () => {
  process.kill(process.pid, "SIGSEGV");
});
