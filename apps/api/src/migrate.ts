// Brings the database up to date, then exits: the deploy runs this before it rolls out a new API revision.
import { migrate } from "@honestonions/db";

const url = process.env["WORKER_DATABASE_URL"];
if (url === undefined || url === "") throw new Error("WORKER_DATABASE_URL must be set");
await migrate(url);
process.stdout.write(`${JSON.stringify({ level: "info", msg: "migrations applied" })}\n`);
