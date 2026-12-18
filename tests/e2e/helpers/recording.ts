import type { Page } from "@playwright/test";
import { e2eProjectName } from "./auth";

const backendPort = Number(process.env.E2E_PORT || 5000);
const API_BASE = process.env.NEXT_PUBLIC_API_BASE || `http://localhost:${backendPort}`;

export async function getFirstProject(
  page: Page,
  preferredName: string = e2eProjectName,
): Promise<{ id: string; name: string }> {
  return page.evaluate(
    async ({ apiBase, targetName }) => {
      const response = await fetch(`${apiBase}/api/projects`, { credentials: "include" });
      if (!response.ok) {
        throw new Error(`GET /api/projects failed (${response.status})`);
      }

      const data = await response.json() as { projects?: Array<Record<string, unknown>> };
      const projects = data.projects || [];
      const project = projects.find((item) => String(item.name || "") === targetName) || projects[0];
      if (!project) {
        throw new Error("No projects available for recording e2e");
      }

      return {
        id: String(project.entityId || project.id || project._id || ""),
        name: String(project.name || ""),
      };
    },
    { apiBase: API_BASE, targetName: preferredName },
  );
}

/** Returns the first test case entity ID in the project (read-only preview/gating checks). */
export async function getFirstTestCase(page: Page, { projectId }: { projectId: string }): Promise<{ id: string }> {
  return page.evaluate(
    async ({ scopedProjectId, apiBase }) => {
      const response = await fetch(`${apiBase}/api/test-cases?projectId=${encodeURIComponent(scopedProjectId)}`, {
        credentials: "include",
      });
      if (!response.ok) {
        throw new Error(`GET /api/test-cases failed (${response.status})`);
      }

      const data = await response.json() as { testCases?: Array<Record<string, unknown>> };
      const testCase = (data.testCases || [])[0];
      if (!testCase) {
        throw new Error("No test cases available for recording e2e");
      }

      return {
        id: String(testCase.entityId || testCase.id || testCase._id || ""),
      };
    },
    { scopedProjectId: projectId, apiBase: API_BASE },
  );
}

/** Creates a dedicated test case so merge tests do not mutate shared manual E2E plan cases. */
export async function createRecordingTargetTestCase(
  page: Page,
  { projectId }: { projectId: string },
): Promise<{ id: string }> {
  return page.evaluate(
    async ({ scopedProjectId, apiBase }) => {
      function readCookie(cookieName: string) {
        const match = document.cookie.match(
          new RegExp(`(?:^|; )${cookieName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}=([^;]*)`),
        );
        return match ? decodeURIComponent(match[1]) : "";
      }

      const groupsResponse = await fetch(
        `${apiBase}/api/test-case-groups?projectId=${encodeURIComponent(scopedProjectId)}`,
        { credentials: "include" },
      );
      if (!groupsResponse.ok) {
        throw new Error(`GET /api/test-case-groups failed (${groupsResponse.status})`);
      }

      const groupsData = await groupsResponse.json() as { groups?: Array<Record<string, unknown>> };
      const group = (groupsData.groups || [])[0];
      const groupId = String(group?.entityId || group?.id || group?._id || "");
      if (!groupId) {
        throw new Error("No test case group available for recording merge target");
      }

      const csrf = readCookie("tcm_csrf");
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (csrf) {
        headers["X-CSRF-Token"] = csrf;
      }

      const suffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 100)}`;
      const response = await fetch(`${apiBase}/api/test-cases`, {
        method: "POST",
        credentials: "include",
        headers,
        body: JSON.stringify({
          projectId: scopedProjectId,
          groupId,
          caseKey: `TC-REC-${suffix}`,
          title: `E2E Recording Merge Target ${suffix}`,
          steps: [{ action: "Initial manual step", expected: "Ready for merge" }],
          automation: { enabled: false },
        }),
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`POST /api/test-cases failed (${response.status}): ${text}`);
      }

      const data = await response.json() as { testCase?: Record<string, unknown> };
      const testCase = data.testCase;
      const id = String(testCase?.entityId || testCase?.id || testCase?._id || "");
      if (!id) {
        throw new Error("Created test case missing id");
      }

      return { id };
    },
    { scopedProjectId: projectId, apiBase: API_BASE },
  );
}

/** Seeds a ready_for_review session with login-flow events (intent blocks + draft steps). */
export async function createReadyRecordingSession(
  page: Page,
  { projectId }: { projectId: string },
): Promise<string> {
  return page.evaluate(
    async ({ projectId: scopedProjectId, apiBase }) => {
      function readCookie(cookieName: string) {
        const match = document.cookie.match(
          new RegExp(`(?:^|; )${cookieName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}=([^;]*)`),
        );
        return match ? decodeURIComponent(match[1]) : "";
      }

      async function post(path: string, body: unknown) {
        const csrf = readCookie("tcm_csrf");
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (csrf) {
          headers["X-CSRF-Token"] = csrf;
        }

        const response = await fetch(`${apiBase}${path}`, {
          method: "POST",
          credentials: "include",
          headers,
          body: JSON.stringify(body),
        });

        if (!response.ok) {
          const text = await response.text();
          throw new Error(`POST ${path} failed (${response.status}): ${text}`);
        }

        return response.json();
      }

      const startBody = await post("/api/recording/sessions", {
        projectId: scopedProjectId,
        baseUrl: "http://localhost:3000/login",
      }) as { session: { id: string } };

      const sessionId = startBody.session.id;

      await post(`/api/recording/sessions/${sessionId}/events`, {
        events: [
          {
            rawType: "input",
            pageUrl: "http://localhost:3000/login",
            payload: { name: "username", value: "admin" },
          },
          {
            rawType: "click",
            pageUrl: "http://localhost:3000/login",
            payload: { testid: "login-btn", role: "button", roleName: "Đăng nhập" },
          },
        ],
      });

      await post(`/api/recording/sessions/${sessionId}/stop`, {});

      return sessionId;
    },
    { projectId, apiBase: API_BASE },
  );
}

export async function fetchRecordingSessionViaBrowser(page: Page, sessionId: string) {
  return page.evaluate(
    async ({ id, apiBase }) => {
      const response = await fetch(`${apiBase}/api/recording/sessions/${encodeURIComponent(id)}`, {
        credentials: "include",
      });
      if (!response.ok) {
        throw new Error(`GET session failed (${response.status})`);
      }
      return response.json();
    },
    { id: sessionId, apiBase: API_BASE },
  );
}
