import { importAgentsMd } from "../../src/store";

const [memDir, projectRoot] = process.argv.slice(2);
if (!memDir || !projectRoot) throw new Error("usage: cross-process-import <memDir> <projectRoot>");

await importAgentsMd(memDir, projectRoot);
