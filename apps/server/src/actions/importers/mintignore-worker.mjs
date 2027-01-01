import { parentPort, workerData } from 'node:worker_threads';
import ignore from 'ignore';

// All paths come from the Git tree. allowRelativePaths also permits a literal
// "..." directory, which ignore otherwise mistakes for a parent traversal.
const { rules, paths, baseDir } = workerData;
const matcher = ignore({ ignorecase: false, allowRelativePaths: true }).add(rules);
parentPort.postMessage(paths.filter((path) => path.startsWith(baseDir) && matcher.ignores(path.slice(baseDir.length))));
