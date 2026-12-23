import { describe, expect, it } from "vitest";
import {
	isAdmin,
	tenantEnvelope,
	tenantKey,
	tenantObjectName,
	type TenantContext,
} from "../src/tenant";

const alice: TenantContext = {
	orgId: "org-alice",
	userId: "user-alice",
	role: "admin",
	tier: "shared",
	databaseBinding: "HYPERDRIVE",
};

const bob: TenantContext = {
	...alice,
	orgId: "org-bob",
	userId: "user-bob",
	role: "member",
};

describe("tenant helpers", () => {
	it("builds KV keys scoped to one company and encodes every part", () => {
		expect(tenantKey(alice, "settings")).toBe("org:org-alice:settings");
		expect(tenantKey(alice, "notes", "n-1")).toBe("org:org-alice:notes:n-1");
		expect(tenantKey(alice, "settings")).not.toBe(tenantKey(bob, "settings"));

		// A colon in a part or company id can never forge another company's key.
		expect(tenantKey({ orgId: "a:b" }, "c")).toBe("org:a%3Ab:c");
		expect(tenantKey(alice, "b:settings")).toBe("org:org-alice:b%3Asettings");
		expect(tenantKey(alice, "b:settings")).not.toBe(
			tenantKey({ orgId: "org-alice:b" }, "settings"),
		);
		expect(tenantKey(alice, 42)).toBe("org:org-alice:42");
	});

	it("refuses to build a tenant key without a company or part", () => {
		expect(() => tenantKey({ orgId: "" }, "settings")).toThrow(/org id/i);
		expect(() => tenantKey(alice)).toThrow(/at least one part/i);
		expect(() => tenantKey(alice, "")).toThrow(/must not be empty/i);
	});

	it("gives every company a deterministic, URL-safe object name", () => {
		expect(tenantObjectName(alice)).toBe("org:org-alice");
		expect(tenantObjectName(bob)).toBe("org:org-bob");
		expect(tenantObjectName({ orgId: "a/b c" })).toBe("org:a%2Fb%20c");
		expect(() => tenantObjectName({ orgId: "  " })).toThrow(/org id/i);
	});

	it("builds a tenant envelope with exactly orgId, userId and requestId", () => {
		const envelope = tenantEnvelope(alice, "req-123");
		expect(envelope).toEqual({
			orgId: "org-alice",
			userId: "user-alice",
			requestId: "req-123",
		});
		expect(Object.keys(envelope).sort()).toEqual([
			"orgId",
			"requestId",
			"userId",
		]);
		expect(() => tenantEnvelope(alice, "")).toThrow(/requestId/);
		expect(() => tenantEnvelope({ orgId: "", userId: "u" }, "r")).toThrow();
	});

	it("treats only the admin role (including comma lists) as admin", () => {
		expect(isAdmin(alice)).toBe(true);
		expect(isAdmin({ role: "admin" })).toBe(true);
		expect(isAdmin({ role: "member,admin" })).toBe(true);
		expect(isAdmin({ role: "admin, member" })).toBe(true);
		expect(isAdmin({ role: "administrator" })).toBe(false);
		expect(isAdmin({ role: "member" })).toBe(false);
		expect(isAdmin({ role: "owner" })).toBe(false);
		expect(isAdmin({ role: "" })).toBe(false);
	});
});
