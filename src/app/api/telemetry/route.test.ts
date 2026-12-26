import { describe, it, expect, vi, afterEach } from "vitest";
import { POST } from "./route";
import { NextRequest } from "next/server";

afterEach(() => vi.restoreAllMocks());

function makeLog(sessionId = "test-session", extra: Record<string, unknown> = {}) {
  return {
    ts: new Date().toISOString(),
    level: "info" as const,
    event: "test_event",
    service: "budget-boss-web",
    sessionId,
    ...extra,
  };
}

function telemetryRequest(payload: unknown) {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  return new NextRequest("http://localhost:3000/api/telemetry", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
}

describe("POST /api/telemetry", () => {
  it("accepts LogEvent with primitive extra fields and returns 204", async () => {
    const payload = {
      logs: [
        {
          ts: new Date().toISOString(),
          level: "info",
          event: "sync_succeeded",
          service: "budget-boss-web",
          sessionId: "test-session",
          durationMs: 42,
          errorName: "NoError",
          isTest: true,
        },
      ],
      metrics: [
        {
          ts: new Date().toISOString(),
          service: "budget-boss-web",
          sessionId: "test-session",
          metric: "sync_duration_ms",
          value: 42,
          unit: "ms",
        },
      ],
    };

    const req = new NextRequest("http://localhost:3000/api/telemetry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const res = await POST(req);
    expect(res.status).toBe(204);
  });

  it("returns 400 on invalid JSON", async () => {
    const req = new NextRequest("http://localhost:3000/api/telemetry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "invalid-json",
    });

    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  // Regression guard for P2-C3: an unauthenticated caller could previously
  // POST an unbounded payload that was re-emitted verbatim to server logs.
  it("rejects request bodies larger than 32 KB with 413", async () => {
    const sessionId = `oversize-${Date.now()}`;
    const payload = { logs: [makeLog(sessionId, { blob: "x".repeat(40 * 1024) })] };
    const res = await POST(telemetryRequest(payload));
    expect(res.status).toBe(413);
  });

  it("rejects over-long string fields with 400 before they reach the log sink", async () => {
    const sessionId = `longfield-${Date.now()}`;
    const payload = { logs: [makeLog(sessionId, { event: "x".repeat(256) })] };
    const res = await POST(telemetryRequest(payload));
    expect(res.status).toBe(400);
  });

  // F35: the rate key must not be a client-controlled sessionId — rotating it
  // from the same network identity must not reset the bucket.
  it("rate-limits by network identity even when the sessionId rotates", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const makeReq = (sessionId: string) =>
      new NextRequest("http://localhost:3000/api/telemetry", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "203.0.113.77",
        },
        body: JSON.stringify({ logs: [makeLog(sessionId)] }),
      });
    for (let i = 0; i < 120; i++) {
      expect((await POST(makeReq(`rotating-${i}`))).status).toBe(204);
    }
    expect((await POST(makeReq("rotating-final"))).status).toBe(429);
  });

  it("rate-limits a session that floods the endpoint with 429", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const sessionId = `flood-${Date.now()}`;
    const payload = { logs: [makeLog(sessionId)] };

    for (let i = 0; i < 120; i++) {
      expect((await POST(telemetryRequest(payload))).status).toBe(204);
    }
    expect((await POST(telemetryRequest(payload))).status).toBe(429);
  });

  // Finding 8: when no IP headers are present, sessionId takes priority over
  // Origin so different users behind the same Origin do not share one bucket.
  it("keeps separate session buckets under the same Origin when IP headers are absent", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const makeReq = (sessionId: string) =>
      new NextRequest("http://localhost:3000/api/telemetry", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "https://budgetboss.example",
        },
        body: JSON.stringify({ logs: [makeLog(sessionId)] }),
      });

    for (let i = 0; i < 120; i++) {
      expect((await POST(makeReq("session-origin-a"))).status).toBe(204);
    }
    expect((await POST(makeReq("session-origin-a"))).status).toBe(429);
    expect((await POST(makeReq("session-origin-b"))).status).toBe(204);
  });

  it("prefers x-vercel-forwarded-for over x-real-ip and x-forwarded-for", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const makeReq = (sessionId: string, vercelIp: string) =>
      new NextRequest("http://localhost:3000/api/telemetry", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-vercel-forwarded-for": vercelIp,
          "x-real-ip": "198.51.100.1",
          "x-forwarded-for": "198.51.100.2",
        },
        body: JSON.stringify({ logs: [makeLog(sessionId)] }),
      });

    for (let i = 0; i < 120; i++) {
      expect((await POST(makeReq(`vercel-${i}`, "192.0.2.10"))).status).toBe(204);
    }
    expect((await POST(makeReq("vercel-final", "192.0.2.10"))).status).toBe(429);
    expect((await POST(makeReq("vercel-other", "192.0.2.11"))).status).toBe(204);
  });

  it("uses x-real-ip when x-vercel-forwarded-for is absent", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const makeReq = (sessionId: string) =>
      new NextRequest("http://localhost:3000/api/telemetry", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-real-ip": "198.51.100.55",
        },
        body: JSON.stringify({ logs: [makeLog(sessionId)] }),
      });

    for (let i = 0; i < 120; i++) {
      expect((await POST(makeReq(`realip-${i}`))).status).toBe(204);
    }
    expect((await POST(makeReq("realip-final"))).status).toBe(429);
  });
});