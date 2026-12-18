import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";
import {
	analyticsSql,
	buildAnalytics,
	DAY_MS,
	dayOfKey,
	dayStart,
	localDay,
	localDaySql,
	readAnalytics,
	slope,
	streaks,
	tzOffset,
	tzSegments,
	weekdayOf,
} from "../../src/server/analytics";
import { db } from "../../src/server/db";
import { saveChanges, validateChanges } from "../../src/server/userdata";
import { createD1 } from "./stubs/d1";

const { d1, sqlite } = createD1();
(env as unknown as { DB: D1Database }).DB = d1;

const HOUR = 3600_000;
/** Instant of a wall-clock time in India (UTC+5:30, no DST). Months are 1-based. */
const ist = (m: number, d: number, h = 0, min = 0) =>
	Date.UTC(2026, m - 1, d, h, min) - 5.5 * HOUR;
const NOW = Date.UTC(2026, 11, 15, 12); // 17:30 on Tue 15 Dec in India

let n = 0;
function task(id: string, over: Record<string, unknown> = {}) {
	const t = ist(12, 1, 9);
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
const done = (completedAt: number, over: Record<string, unknown> = {}) => ({
	status: "done",
	completedAt,
	...over,
});

async function save(
	userId: string,
	body: Parameters<typeof validateChanges>[0],
) {
	const changes = validateChanges(body);
	if (typeof changes === "string") throw new Error(changes);
	const problem = await saveChanges(userId, changes);
	if (problem) throw new Error(problem);
}
const event = (
	u: string,
	at: number,
	taskId: string,
	type: string,
	from: unknown = null,
	to: unknown = null,
) =>
	sqlite
		.prepare(
			"INSERT INTO task_events (user_id, at, task_id, type, from_value, to_value) VALUES (?, ?, ?, ?, ?, ?)",
		)
		.run(u, at, taskId, type, from as number, to as number);
const occurrence = (
	u: string,
	series: string,
	at: number,
	due: number | null,
) =>
	sqlite
		.prepare(
			"INSERT INTO task_occurrences (user_id, series_id, occurrence_at, task_id, due_at, completed_at) VALUES (?, ?, ?, ?, ?, ?)",
		)
		.run(u, series, at, series, due, at);

beforeAll(async () => {
	await db();
	for (const u of ["a1", "a2", "ny"])
		sqlite
			.prepare(
				"INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, 0)",
			)
			.run(u, `${u}@example.com`, u);
	await save("a1", {
		state: { seq: 0 },
		upserts: [
			task(
				"t1",
				done(ist(12, 15, 10), {
					createdAt: ist(12, 13, 10),
					dueAt: ist(12, 16, 9),
					categoryId: "work",
					priority: "high",
				}),
			),
			task(
				"t2",
				done(ist(12, 14, 18), {
					createdAt: ist(12, 14, 8),
					dueAt: ist(12, 14, 12),
					categoryId: "work",
				}),
			),
			task(
				"t3",
				done(ist(12, 13, 23), {
					createdAt: ist(12, 10, 9),
					dueAt: ist(12, 13),
					allDay: true,
					priority: "low",
				}),
			),
			task("t4", { createdAt: ist(12, 1, 9), dueAt: ist(12, 12, 9) }),
			task(
				"t5",
				done(ist(12, 5, 9), {
					createdAt: ist(12, 4, 9),
					dueAt: ist(12, 6, 9),
					categoryId: "work",
					priority: "high",
				}),
			),
			task(
				"t6",
				done(ist(12, 15, 9), {
					createdAt: ist(12, 15, 8),
					deletedAt: ist(12, 15, 9),
				}),
			),
			task("t7", { createdAt: ist(12, 15, 8) }),
			task(
				"t8",
				done(ist(12, 11, 8), {
					createdAt: ist(12, 10, 9),
					dueAt: ist(12, 11, 9),
					categoryId: "home",
					recurrence: { freq: "daily", interval: 1 },
				}),
			),
			task("t9", {
				createdAt: ist(12, 3, 9),
				dueAt: ist(12, 14, 9),
				recurrence: { freq: "weekly", interval: 1 },
			}),
			task("t10", { createdAt: ist(12, 3, 9), dueAt: ist(12, 15, 20) }),
			task("t11", {
				createdAt: ist(12, 3, 9),
				dueAt: ist(12, 15),
				allDay: true,
			}),
			// 20:00 UTC on the 14th is already 01:30 on the 15th in India.
			task(
				"t12",
				done(Date.UTC(2026, 11, 14, 20), {
					createdAt: Date.UTC(2026, 11, 14, 19),
				}),
			),
			// Completed, then reopened: must not count as completed.
			task("t13", done(ist(12, 14, 9), { createdAt: ist(12, 14, 8) })),
		],
	});
	await save("a1", {
		upserts: [task("t13", { createdAt: ist(12, 14, 8), dueAt: null })],
	});
	// That save logged a 'reopened' event at the real clock time; pin it to a known time instead.
	expect(
		sqlite
			.prepare(
				"DELETE FROM task_events WHERE task_id = 't13' AND type = 'reopened'",
			)
			.run().changes,
	).toBe(1);
	event("a1", ist(12, 8, 9), "t13", "reopened", "done", "todo");

	event(
		"a1",
		ist(12, 10, 9),
		"t4",
		"rescheduled",
		ist(12, 11, 9),
		ist(12, 12, 9),
	);
	event(
		"a1",
		ist(12, 11, 9),
		"t4",
		"rescheduled",
		ist(12, 12, 9),
		ist(12, 10, 9),
	);
	event("a1", ist(12, 5, 9), "t2", "rescheduled", ist(12, 6, 9), ist(12, 7, 9));
	event("a1", ist(12, 13, 9), "t4", "reopened", "done", "todo");
	occurrence("a1", "s1", ist(12, 11, 8), ist(12, 11, 9));
	occurrence("a1", "s1", ist(12, 12, 22), ist(12, 12, 9));
	occurrence("a1", "s1", ist(12, 7, 9), ist(12, 6, 9));
	occurrence("a1", "p1", ist(12, 15, 7), null);
	occurrence("a1", "p1", ist(12, 15, 9), null);

	// Another user's data must never show up.
	await save("a2", {
		state: { seq: 0 },
		upserts: [
			task(
				"x1",
				done(ist(12, 15, 9), {
					createdAt: ist(12, 15, 8),
					dueAt: ist(12, 14, 9),
				}),
			),
		],
	});
	event("a2", ist(12, 15, 9), "x1", "rescheduled", 1, 2);
});

describe("time zones", () => {
	test("offsets follow daylight saving time", () => {
		expect(tzOffset("America/New_York", Date.UTC(2026, 0, 10))).toBe(-5 * HOUR);
		expect(tzOffset("America/New_York", Date.UTC(2026, 6, 10))).toBe(-4 * HOUR);
		expect(tzOffset("Asia/Kolkata", NOW)).toBe(5.5 * HOUR);
		const segs = tzSegments(
			"America/New_York",
			Date.UTC(2026, 0, 1),
			Date.UTC(2026, 11, 31),
		);
		expect(segs.slice(1)).toEqual([
			[Date.UTC(2026, 2, 8, 7), -4 * HOUR],
			[Date.UTC(2026, 10, 1, 6), -5 * HOUR],
		]);
	});

	test("local days and midnights", () => {
		const segs = tzSegments(
			"America/New_York",
			Date.UTC(2026, 1, 1),
			Date.UTC(2026, 3, 1),
		);
		const mar8 = Date.UTC(2026, 2, 8) / DAY_MS;
		expect(localDay(Date.UTC(2026, 2, 8, 4, 30), segs)).toBe(mar8 - 1); // 23:30 EST on the 7th
		expect(localDay(Date.UTC(2026, 2, 8, 5, 30), segs)).toBe(mar8);
		expect(localDay(Date.UTC(2026, 2, 9, 3, 30), segs)).toBe(mar8); // 23:30 EDT on the 8th
		expect(dayStart(mar8, segs)).toBe(Date.UTC(2026, 2, 8, 5));
		expect(dayStart(mar8 + 1, segs)).toBe(Date.UTC(2026, 2, 9, 4));
		expect(
			weekdayOf(localDay(NOW, tzSegments("Asia/Kolkata", NOW - DAY_MS, NOW))),
		).toBe(2); // Tuesday
	});

	test("the SQL local day matches the JavaScript one", () => {
		for (const tz of [
			"UTC",
			"Asia/Kolkata",
			"America/New_York",
			"Australia/Lord_Howe",
		]) {
			const from = Date.UTC(2026, 0, 1);
			const to = Date.UTC(2026, 11, 31);
			const segs = tzSegments(tz, from, to);
			for (let t = from; t < to; t += 7 * HOUR + 13 * 60_000) {
				const row = sqlite
					.prepare(`SELECT ${localDaySql("?1", segs)} AS d`)
					.get(t) as { d: number };
				if (row.d !== localDay(t, segs))
					throw new Error(
						`${tz} ${new Date(t).toISOString()}: ${row.d} != ${localDay(t, segs)}`,
					);
			}
		}
	});
});

describe("aggregates from D1", () => {
	test("period summary: completions, created, deadlines, reschedules, recurring", async () => {
		const a = await readAnalytics(d1, "a1", {
			tz: "Asia/Kolkata",
			days: 7,
			now: NOW,
		});
		const today = Date.UTC(2026, 11, 15) / DAY_MS;
		expect(a.today).toBe(today);
		expect(a.series).toHaveLength(14);
		expect(a.series.slice(7).map((s) => s.completed)).toEqual([
			0, 0, 1, 0, 1, 1, 2,
		]);
		expect(a.current).toMatchObject({
			completed: 5, // t1, t2, t3, t8, t12 — not the trashed t6 or the reopened t13
			created: 7, // t1, t2, t3, t7, t8, t12, t13
			onTimeRate: 0.75, // t2 was late
			deadlinesDue: 5, // t2, t3, t4, t8, t9; t10 and the all-day t11 are still today
			deadlinesMissed: 3,
			completionRate: 0.6,
			adherence: 0.4,
			reschedules: 2,
			rescheduledTasks: 1,
			postponed: 1,
			reopened: 1,
			recurringDue: 2,
			recurringMet: 1,
			consistency: 0.5,
			activeDays: 5,
		});
		expect(a.current.avgCompletionMs).toBe(
			((48 + 10 + 86 + 23 + 1) * HOUR) / 5,
		);
		expect(a.previous).toMatchObject({
			completed: 1,
			created: 4,
			deadlinesDue: 1,
			adherence: 1,
			reschedules: 1,
			postponed: 1,
			reopened: 1,
			activeDays: 2,
		});
		expect(a.trendPerWeek).toBeCloseTo((8 / 28) * 7);
	});

	test("breakdowns, weekdays, best days, streaks, recurring series", async () => {
		const a = await readAnalytics(d1, "a1", {
			tz: "Asia/Kolkata",
			days: 7,
			now: NOW,
		});
		const day = (m: number, d: number) => Date.UTC(2026, m - 1, d) / DAY_MS;
		expect(a.byCategory.find((c) => c.key === "work")).toMatchObject({
			completed: 2,
			withDue: 2,
			onTime: 1,
			previous: 1,
		});
		expect(a.byCategory.find((c) => c.key === null)).toMatchObject({
			completed: 2,
			previous: 0,
		});
		expect(a.byCategory.find((c) => c.key === "home")).toMatchObject({
			completed: 1,
			onTime: 1,
		});
		expect(a.byPriority.find((c) => c.key === "high")).toMatchObject({
			completed: 1,
			previous: 1,
		});
		expect(a.byPriority.find((c) => c.key === "medium")).toMatchObject({
			completed: 3,
		});
		expect(a.weekdays).toEqual([1, 1, 2, 0, 0, 1, 0]);
		expect(a.topDays).toEqual([
			{ day: day(12, 15), completed: 2 },
			{ day: day(12, 14), completed: 1 },
			{ day: day(12, 13), completed: 1 },
		]);
		expect(a.streak).toEqual({ current: 5, longest: 5, activeToday: true });
		expect(a.recurring).toEqual(
			expect.arrayContaining([
				{
					seriesId: "s1",
					completed: 2,
					onSchedule: 2,
					activeDays: 2,
					previous: 1,
				},
				{
					seriesId: "p1",
					completed: 2,
					onSchedule: 2,
					activeDays: 1,
					previous: 0,
				},
			]),
		);
	});

	test("a different time zone moves completions to other days", async () => {
		const a = await readAnalytics(d1, "a1", { tz: "UTC", days: 7, now: NOW });
		// t12 (20:00 UTC on the 14th) now lands on the 14th.
		expect(a.series.slice(7).map((s) => s.completed)).toEqual([
			0, 0, 1, 0, 1, 2, 1,
		]);
	});

	test("days follow daylight saving time", async () => {
		await save("ny", {
			state: { seq: 0 },
			upserts: [
				task(
					"n1",
					done(Date.UTC(2026, 2, 8, 4, 30), {
						createdAt: Date.UTC(2026, 2, 1),
					}),
				),
				task(
					"n2",
					done(Date.UTC(2026, 2, 8, 5, 30), {
						createdAt: Date.UTC(2026, 2, 1),
					}),
				),
				task(
					"n3",
					done(Date.UTC(2026, 2, 9, 3, 30), {
						createdAt: Date.UTC(2026, 2, 1),
					}),
				),
			],
		});
		const a = await readAnalytics(d1, "ny", {
			tz: "America/New_York",
			days: 2,
			now: Date.UTC(2026, 2, 9, 12),
		});
		expect(a.series.map((s) => s.completed)).toEqual([0, 1, 2, 0]); // Mar 6, 7, 8, 9
		expect(a.previous.completed).toBe(1);
		expect(a.current.completed).toBe(2);
	});

	test("other users' rows are never counted", async () => {
		const a = await readAnalytics(d1, "a2", {
			tz: "Asia/Kolkata",
			days: 7,
			now: NOW,
		});
		expect(a.current).toMatchObject({
			completed: 1,
			created: 1,
			reschedules: 1,
			deadlinesDue: 1,
			adherence: 0,
		});
		expect(a.recurring).toEqual([]);
	});

	test("queries use range indexes, not table scans", () => {
		const sql = analyticsSql(
			tzSegments("Asia/Kolkata", NOW - 30 * DAY_MS, NOW),
		);
		const plan = (q: string, params: unknown[]) =>
			(
				sqlite
					.prepare(`EXPLAIN QUERY PLAN ${q}`)
					.all(...(params as number[])) as { detail: string }[]
			)
				.map((r) => r.detail)
				.join("\n");
		expect(plan(sql.completions, ["a1", 0, 1])).toContain(
			"tasks_user_completed",
		);
		expect(plan(sql.created, ["a1", 0, 1])).toContain("tasks_user_created");
		expect(plan(sql.deadlines, ["a1", 0, 1, 0, 0])).toContain("tasks_user_due");
		expect(plan(sql.events, ["a1", 0, 1, 0])).toMatch(
			/SEARCH task_events USING PRIMARY KEY \(user_id=\? AND at>\? AND at<\?\)/,
		);
		for (const q of Object.values(sql))
			expect(
				plan(
					q,
					["a1", 0, 1, 0, 0].slice(
						0,
						(q.match(/\?\d/g) ?? []).reduce(
							(m, p) => Math.max(m, Number(p.slice(1))),
							0,
						),
					),
				),
			).not.toMatch(/SCAN tasks\b/);
	});
});

describe("filters, custom ranges and most-rescheduled tasks", () => {
	const base = { tz: "Asia/Kolkata", days: 7, now: NOW };

	test("most-rescheduled tasks come from the change history, with postponements", async () => {
		const a = await readAnalytics(d1, "a1", base);
		// t4 moved twice this period (once later, once earlier); t2's move was in the previous period.
		expect(a.rescheduledTop).toEqual([{ taskId: "t4", changes: 2, postponed: 1 }]);
	});

	test("category, priority and uncategorised filters narrow every aggregate", async () => {
		const work = await readAnalytics(d1, "a1", { ...base, filter: { category: "work" } });
		expect(work.current).toMatchObject({ completed: 2, created: 2, reschedules: 0 });
		expect(work.previous).toMatchObject({ completed: 1, reschedules: 1 });
		expect(work.rescheduledTop).toEqual([]);
		expect(work.byCategory.map((b) => b.key)).toEqual(["work"]);

		const high = await readAnalytics(d1, "a1", { ...base, filter: { priority: "high" } });
		expect(high.current.completed).toBe(1);
		expect(high.previous.completed).toBe(1);

		const none = await readAnalytics(d1, "a1", { ...base, filter: { category: "" } });
		expect(none.current.completed).toBe(2); // t3 and t12
		expect(none.rescheduledTop.map((r) => r.taskId)).toEqual(["t4"]);

		const nobody = await readAnalytics(d1, "a1", { ...base, filter: { assignee: "someone-else" } });
		expect(nobody.current).toMatchObject({ completed: 0, created: 0, deadlinesDue: 0, reschedules: 0 });
		expect(nobody.recurring).toEqual([]);
	});

	test("a custom range ends on its last day; streaks still run to today", async () => {
		const today = Date.UTC(2026, 11, 15) / DAY_MS;
		const full = await readAnalytics(d1, "a1", base);
		const a = await readAnalytics(d1, "a1", { ...base, end: today - 1 });
		expect(a.today).toBe(today - 1);
		expect(a.start).toBe(today - 7);
		expect(a.current.completed).toBe(3); // t8, t3, t2 — t1 and t12 fall on the 15th
		expect(a.streak).toEqual(full.streak);
		// An end in the future is clamped to today.
		expect((await readAnalytics(d1, "a1", { ...base, end: today + 5 })).today).toBe(today);
	});

	test("dayOfKey reads calendar dates and rejects impossible ones", () => {
		expect(dayOfKey("2026-12-15")).toBe(Date.UTC(2026, 11, 15) / DAY_MS);
		expect(dayOfKey("2026-02-30")).toBeNull();
		expect(dayOfKey("15/12/2026")).toBeNull();
	});
});

describe("pure helpers", () => {
	test("streaks keep going until a whole day passes", () => {
		expect(streaks([10, 11, 12], 13)).toEqual({
			current: 3,
			longest: 3,
			activeToday: false,
		});
		expect(streaks([10, 11, 13], 13)).toEqual({
			current: 1,
			longest: 2,
			activeToday: true,
		});
		expect(streaks([1, 2, 3, 4, 9], 12)).toEqual({
			current: 0,
			longest: 4,
			activeToday: false,
		});
		expect(streaks([], 5)).toEqual({
			current: 0,
			longest: 0,
			activeToday: false,
		});
	});

	test("trend slope", () => {
		expect(slope([1, 2, 3, 4])).toBeCloseTo(1);
		expect(slope([4, 4, 4])).toBe(0);
		expect(slope([5])).toBe(0);
	});

	test("empty data gives nulls, not NaN", () => {
		const a = buildAnalytics({
			tz: "UTC",
			days: 7,
			today: 100,
			completions: [],
			created: [],
			deadlines: [],
			events: [],
			activeDays: [],
			occurrences: [],
		});
		expect(a.current).toMatchObject({
			completed: 0,
			completionRate: null,
			adherence: null,
			onTimeRate: null,
			avgCompletionMs: null,
			consistency: null,
		});
		expect(a.series).toHaveLength(14);
	});
});

describe("Home and Insights agree", () => {
	test("localMomentum (Home, browser-side) matches the server aggregates for the same 7 days and time zone", async () => {
		const { localMomentum } = await import("../../src/app/lib/tasks");
		sqlite
			.prepare(
				"INSERT INTO users (id, email, name, created_at) VALUES ('hx', 'hx@example.com', 'hx', 0)",
			)
			.run();
		const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
		const now = Date.now();
		const D = DAY_MS;
		const tasks = [
			task("h1", done(now - 1 * D, { dueAt: now - 2 * D })), // late
			task("h2", done(now - 2 * D, { dueAt: now })), // on time
			task("h3", done(now - 3 * D, { recurrence: { freq: "daily", interval: 1 }, dueAt: now - 3 * D, seriesId: "h3" })),
			task("h4", done(now - 9 * D)), // previous week
			task("h5", done(now - 4 * D, { deletedAt: now })), // trashed: ignored by both
			task("h6", {
				type: "perpetual",
				completions: [now - 5 * D, now - 6 * D],
				updatedAt: now,
			}),
			task("h7", { status: "todo", dueAt: now - D }),
			task("h8", { type: "perpetual", completions: [now - 7 * D], deletedAt: now, updatedAt: now }), // trashed log
		];
		// Created first, then completed/logged, so history and occurrences are recorded as in the app.
		await save("hx", { state: { seq: 0 }, upserts: tasks.map((t) => ({ ...t, status: "todo", completedAt: null, completions: [] })) });
		await save("hx", { upserts: tasks });
		const home = localMomentum(tasks as never, now);
		const server = await readAnalytics(d1, "hx", { tz, days: 7, now });
		expect(home.current).toBe(server.current.completed);
		expect(home.previous).toBe(server.previous.completed);
		expect(home.onTimeRate).toBe(server.current.onTimeRate);
		expect(home.streak).toBe(server.streak.current);
		expect(home.days.map((d) => d.completed)).toEqual(
			server.series.slice(-7).map((s) => s.completed),
		);
	});
});
