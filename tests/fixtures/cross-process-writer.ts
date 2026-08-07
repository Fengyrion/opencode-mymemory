import * as store from "../../src/store";

const [file, prefix, rawCount] = process.argv.slice(2);
if (!file || !prefix || !rawCount) throw new Error("usage: cross-process-writer <file> <prefix> <count>");
const count = Number(rawCount);
if (!Number.isInteger(count) || count < 1) throw new Error("count must be a positive integer");

for (let index = 0; index < count; index++) {
  await store.appendToSection(
    file,
    store.GLOBAL_SECTIONS.auto,
    store.buildEntryBlock("2026-08-06 10:00:00", `#work_fact ${prefix}-${index}`),
  );
}
