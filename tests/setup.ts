import { initDatabase } from "../src/database/database.js";
import { startRunWorker } from "../src/execution/run.queue.js";

initDatabase(":memory:");
startRunWorker();
