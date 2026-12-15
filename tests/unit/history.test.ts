import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";
import { db } from "../../src/server/db";
import { clearHistory, readHistory, TRASH_RETENTION_MS } from "../../src/server/history";
import { runMaintenance } from "../../src/server/maintenance";
import {
	loadUserData,
	saveChanges,
	validateChanges,
} from "../../src/server/userdata";
import { createD1 } from "./stubs/d1";

const { d1, sqlite } = createD1();
(env as unknown as { DB: D1Database }).DB = d1;

const DAY = 24 * 60 * 60 * 1000;
let n = 0;

function task(id: string, over: Record<string, unknown> = {}) {
	const t = Date.now();
	return {
		id,
		seq: ++n,
		title: id,
		description: "",
		status: "todo",
		priority: "medium",
		type: "one_time",
		categoryId: null,
		assigneeId: "me",
		creatorId: "me",
		startAt: null,
		dueAt: null,
		allDay: false,
		reminderMinutes: null,
		recurrence: null,
		dependsOn: [],
		subtasks: [],
		plannedFor: null,
		estimateMin: null,
		position: 0,
		createdAt: t,
		updatedAt: t,
		completedAt: null,
		deletedAt: null,
		completions: [],
		source: null,
		...over,
	};
}

async function save(
	userId: string,
	body: Parameters<typeof validateChanges>[0],
) {
	const changes = validateChanges(body);
	if (typeof changes === "string") throw new Error(changes);
	const problem = await saveChanges(userId, changes);
	if (problem) throw new Error(problem);
}

const events = (userId: string, taskId?: string) =>
	sqlite
		.prepare(
			`SELECT type, from_value AS "from", to_value AS "to" FROM task_events WHERE user_id = ? ${taskId ? "AND task_id = ?" : ""} ORDER BY at`,
		)
		.all(...(taskId ? [userId, taskId] : [userId])) as {
		type: string;
		from: unknown;
		to: unknown;
	}[];
const types = (userId: string, taskId?: string) =>
	events(userId, taskId).map((e) => e.type);
const occurrences = (userId: string) =>
	sqlite
		.prepare(
			"SELECT series_id, occurrence_at, task_id FROM task_occurrences WHERE user_id = ? ORDER BY completed_at",
		)
		.all(userId) as {
		series_id: string;
		occurrence_at: number;
		task_id: string;
	}[];

beforeAll(async () => {
	await db();
	for (const u of ["h1", "h2", "h3", "h4"])
		sqlite
			.prepare(
				"INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, 0)",
			)
			.run(u, `${u}@example.com`, u);
	// Every user starts with an initial upload, which is not history.
	for (const u of ["h1", "h2", "h3", "h4"])
		await save(u, {
			state: { seq: 0 },
			upserts: [task(`${u}-a`), task(`${u}-b`)],
		});
});

describe("task history", () => {
	test('the first upload of a workspace records nothing; later new tasks are "created"', async () => {
		expect(types("h1")).toEqual([]);
		await save("h1", { upserts: [task("h1-new")] });
		expect(types("h1", "h1-new")).toEqual(["created"]);
	});

	test("records completion, status, priority, planning and rescheduling with from/to values", async () => {
		const due = Date.UTC(2026, 11, 20, 9);
		await save("h1", {
			upserts: [
				task("h1-a", {
					status: "in_progress",
					priority: "high",
					plannedFor: "2026-12-16",
					dueAt: due,
				}),
			],
		});
		// Same timestamp: the order is by type, so compare as a set.
		const recorded = events("h1", "h1-a");
		expect(recorded).toHaveLength(4);
		expect(recorded).toEqual(
			expect.arrayContaining([
				{ type: "status", from: "todo", to: "in_progress" },
				{ type: "rescheduled", from: null, to: due },
				{ type: "planned", from: null, to: "2026-12-16" },
				{ type: "priority", from: "medium", to: "high" },
			]),
		);
		await save("h1", {
			upserts: [
				task("h1-a", {
					status: "done",
					completedAt: Date.now() + 1000,
					priority: "high",
					plannedFor: "2026-12-16",
					dueAt: due,
				}),
			],
		});
		expect(types("h1", "h1-a").at(-1)).toBe("completed");
	});

	test("edits that are not meaningful (title, position, description) record nothing", async () => {
		const before = events("h2").length;
		await save("h2", {
			upserts: [
				task("h2-b", {
					title: "Renamed",
					position: -2048,
					description: "More detail",
				}),
			],
		});
		expect(events("h2")).toHaveLength(before);
	});

	test("undo removes the event it reverses instead of adding another", async () => {
		const done = task("h2-a", { status: "done", completedAt: Date.now() });
		await save("h2", { upserts: [done] });
		expect(types("h2", "h2-a")).toEqual(["completed"]);
		await save("h2", { upserts: [task("h2-a")] }); // Undo
		expect(types("h2", "h2-a")).toEqual([]);

		await save("h2", { upserts: [task("h2-a", { dueAt: 1000 })] });
		await save("h2", { upserts: [task("h2-a", { dueAt: 2000 })] });
		await save("h2", { upserts: [task("h2-a", { dueAt: 1000 })] }); // Undo of the second move only
		expect(events("h2", "h2-a")).toEqual([
			{ type: "rescheduled", from: null, to: 1000 },
		]);

		await save("h2", {
			upserts: [task("h2-a", { dueAt: 1000, deletedAt: Date.now() })],
		});
		await save("h2", { upserts: [task("h2-a", { dueAt: 1000 })] }); // Restore via undo
		expect(types("h2", "h2-a")).toEqual(["rescheduled"]);
	});

	test('a permanent delete records "purged"', async () => {
		await save("h2", { deletes: ["h2-b"] });
		expect(types("h2", "h2-b")).toEqual(["purged"]);
	});
});

describe("recurring tasks", () => {
	test("each completed instance is an occurrence of the series", async () => {
		const recurrence = { freq: "weekly", interval: 1 };
		const due1 = Date.UTC(2026, 11, 14, 10);
		const due2 = due1 + 7 * DAY;
		// Completing the first instance; the client creates the next one with the series id.
		await save("h3", {
			upserts: [
				task("h3-a", {
					recurrence,
					dueAt: due1,
					status: "done",
					completedAt: Date.now(),
				}),
				task("h3-next", { recurrence, dueAt: due2, seriesId: "h3-a" }),
			],
		});
		await save("h3", {
			upserts: [
				task("h3-next", {
					recurrence,
					dueAt: due2,
					seriesId: "h3-a",
					status: "done",
					completedAt: Date.now(),
				}),
			],
		});
		expect(occurrences("h3")).toEqual([
			{ series_id: "h3-a", occurrence_at: due1, task_id: "h3-a" },
			{ series_id: "h3-a", occurrence_at: due2, task_id: "h3-next" },
		]);
		// The series id survives the round-trip to the client.
		expect(
			(await loadUserData("h3")).tasks.find((t) => t.id === "h3-next")
				?.seriesId,
		).toBe("h3-a");
		// Reopening (or undoing) an instance removes its occurrence.
		await save("h3", {
			upserts: [task("h3-next", { recurrence, dueAt: due2, seriesId: "h3-a" })],
		});
		expect(occurrences("h3").map((o) => o.task_id)).toEqual(["h3-a"]);
	});

	test("perpetual logs are occurrences, and the automatic due-date advance is not a reschedule", async () => {
		const recurrence = { freq: "daily", interval: 1 };
		await save("h3", {
			upserts: [task("h3-b", { type: "perpetual", recurrence, dueAt: 1000 })],
		});
		const c = Date.now() + 1000;
		await save("h3", {
			upserts: [
				task("h3-b", {
					type: "perpetual",
					recurrence,
					dueAt: 1000 + DAY,
					completions: [c],
				}),
			],
		});
		expect(events("h3", "h3-b").slice(-1)).toEqual([
			{ type: "logged", from: null, to: c },
		]);
		expect(occurrences("h3").find((o) => o.series_id === "h3-b")).toMatchObject(
			{ occurrence_at: c },
		);
	});
});

describe("maintenance", () => {
	test("purges tasks trashed over 30 days ago with their subtasks and dependencies; keeps newer trash", async () => {
		const old = Date.now() - TRASH_RETENTION_MS - DAY;
		await save("h4", {
			upserts: [
				task("h4-a", {
					deletedAt: old,
					subtasks: [{ id: "s1", title: "x", done: false, completedAt: null }],
				}),
				task("h4-b", { deletedAt: Date.now() - DAY }),
				task("h4-c", { dependsOn: ["h4-a"] }),
			],
		});
		sqlite
			.prepare(
				"INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('expired', 'h4', 1, 0), ('valid', 'h4', ?, 0)",
			)
			.run(Date.now() + DAY);

		const result = await runMaintenance();
		expect(result.purged).toBe(1);
		expect(result.expiredSessions).toBe(1);
		const ids = (await loadUserData("h4")).tasks.map((t) => t.id).sort();
		expect(ids).toEqual(["h4-b", "h4-c"]);
		expect(
			sqlite
				.prepare(
					"SELECT COUNT(*) AS n FROM subtasks WHERE user_id = 'h4' AND task_id = 'h4-a'",
				)
				.get(),
		).toEqual(expect.objectContaining({ n: 0 }));
		expect(
			(await loadUserData("h4")).tasks.find((t) => t.id === "h4-c")?.dependsOn,
		).toEqual([]);
		expect(types("h4", "h4-a")).toContain("purged");
		expect(
			sqlite.prepare("SELECT id FROM sessions WHERE user_id = 'h4'").all(),
		).toEqual([expect.objectContaining({ id: "valid" })]);
	});

	test("reminder bookkeeping for tasks that no longer exist is dropped on load", async () => {
		await save("h4", {
			state: {
				seq: 1,
				sentReminders: { "h4-b": 1, "h4-a": 2 },
				sentOverdue: { gone: 3 },
			},
		});
		const state = (await loadUserData("h4")).state;
		expect(state?.sentReminders).toEqual({ "h4-b": 1 });
		expect(state?.sentOverdue).toEqual({});
	});
});

describe("reading history", () => {
	test("returns only the signed-in user’s events, filtered by time and task", async () => {
		const all = await readHistory(d1, "h1", {
			since: 0,
			until: Date.now() + DAY,
			limit: 100,
		});
		expect(all.events.length).toBeGreaterThan(0);
		expect(
			all.events.every((e) =>
				String((e as { taskId: string }).taskId).startsWith("h1-"),
			),
		).toBe(true);
		const one = await readHistory(d1, "h1", {
			since: 0,
			until: Date.now() + DAY,
			limit: 100,
			taskId: "h1-a",
		});
		expect(
			one.events.every((e) => (e as { taskId: string }).taskId === "h1-a"),
		).toBe(true);
		expect(
			(await readHistory(d1, "h1", { since: 0, until: 1, limit: 100 })).events,
		).toEqual([]);
	});
});

describe("clear history", () => {
	test("deletes only this user's events and occurrences, keeps tasks, and bumps the sync version", async () => {
		const count = (table: string, u: string) =>
			(
				sqlite
					.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`)
					.get(u) as { n: number }
			).n;
		const version = (u: string) =>
			(
				sqlite
					.prepare("SELECT version FROM sync_state WHERE user_id = ?")
					.get(u) as { version: number }
			).version;
		await save("h4", {
			upserts: [
				task("h4-a", { status: "done", completedAt: Date.now() }),
				task("h4-b", { dueAt: 5000 }),
			],
		});
		sqlite
			.prepare(
				"INSERT INTO task_occurrences (user_id, series_id, occurrence_at, task_id, due_at, completed_at) VALUES ('h4', 'h4-a', 1, 'h4-a', NULL, 1)",
			)
			.run();
		const others = count("task_events", "h1");
		const tasks = count("tasks", "h4");
		const v = version("h4");
		expect(count("task_events", "h4")).toBeGreaterThan(0);

		const r = await clearHistory(d1, "h4");
		expect(r.events).toBeGreaterThan(0);
		expect(r.occurrences).toBe(1);
		expect(r.version).toBe(v + 1);
		expect(count("task_events", "h4")).toBe(0);
		expect(count("task_occurrences", "h4")).toBe(0);
		expect(count("tasks", "h4")).toBe(tasks);
		expect(count("task_events", "h1")).toBe(others);
		expect(await clearHistory(d1, "h4")).toMatchObject({ events: 0, occurrences: 0 });
	});
});
