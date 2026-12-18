import {
  getUrlOrigin,
  isAllowedRecordingPageUrl,
  isLiveSessionStatus,
  MAX_LOCAL_EVENT_LOG,
  normalizeRecordingConfig,
} from '../lib/extensionConfig.mjs';
import { MESSAGE } from '../lib/messages.mjs';
import { VISUAL_CAPTURE_RAW_TYPES } from '../lib/recordedEventConstants.mjs';
import { EVENT_FLUSH_DEBOUNCE_MS } from '../lib/tcmApiConstants.mjs';
import {
  appendRecordingEvents,
  pauseRecordingSession,
  resumeRecordingSession,
  startRecordingSession,
  stopRecordingSession,
} from '../lib/tcmRecordingApi.mjs';

const LOCAL_EVENTS_KEY = 'tcmRecordingLocalEvents';
const CONFIG_KEY = 'tcmRecordingConfig';
const SESSION_KEY = 'tcmRecordingApiSession';
const PANEL_WINDOW_KEY = 'tcmRecordingPanelWindowId';
const PANEL_URL = chrome.runtime.getURL('popup/popup.html');

let isRecording = false;
let captureVisualsEnabled = false;
let pendingEvents = [];
let flushTimer = null;
let flushPromise = null;
/** Serialize RECORDED_EVENT handling so screenshots cannot reorder the queue. */
let recordedEventChain = Promise.resolve();

let runtimeSession = {
  sessionId: '',
  eventCount: 0,
  status: '',
  lastError: '',
};

const readConfig = async () => {
  const stored = await chrome.storage.local.get(CONFIG_KEY);
  return normalizeRecordingConfig(stored[CONFIG_KEY] || {});
};

const saveConfig = async (config) => {
  const nextConfig = normalizeRecordingConfig(config);
  await chrome.storage.local.set({ [CONFIG_KEY]: nextConfig });
  captureVisualsEnabled = nextConfig.captureVisuals;
  return nextConfig;
};

const readLocalEvents = async () => {
  const stored = await chrome.storage.session.get(LOCAL_EVENTS_KEY);
  const events = stored[LOCAL_EVENTS_KEY];
  return Array.isArray(events) ? events : [];
};

const writeLocalEvents = async (events) => {
  await chrome.storage.session.set({
    [LOCAL_EVENTS_KEY]: events.slice(-MAX_LOCAL_EVENT_LOG),
  });
};

const appendLocalEvent = async (event) => {
  // Local debug log must not keep screenshotBase64/domHtml (MB-scale; fills chrome.storage.session).
  const safeEvent = { ...(event || {}) };
  delete safeEvent.screenshotBase64;
  delete safeEvent.domHtml;
  const events = await readLocalEvents();
  events.push(safeEvent);
  await writeLocalEvents(events);
};

const persistRuntimeSession = async () => {
  await chrome.storage.session.set({ [SESSION_KEY]: runtimeSession });
};

const restoreRuntimeSession = async () => {
  const stored = await chrome.storage.session.get(SESSION_KEY);
  runtimeSession = {
    sessionId: '',
    eventCount: 0,
    status: '',
    lastError: '',
    ...(stored[SESSION_KEY] || {}),
  };
};

const isSessionLive = () =>
  Boolean(runtimeSession.sessionId && isLiveSessionStatus(runtimeSession.status));

const resolveAllowedOrigin = async () => {
  const config = await readConfig();
  return getUrlOrigin(config.baseUrl);
};

const buildStateSnapshot = async () => ({
  isRecording,
  isPaused: runtimeSession.status === 'paused',
  sessionActive: isSessionLive(),
  session: runtimeSession,
  pendingEventCount: pendingEvents.length,
  captureVisuals: captureVisualsEnabled,
  allowedOrigin: await resolveAllowedOrigin(),
});

const respondSessionOk = (sendResponse, flags) => {
  sendResponse({
    ok: true,
    ...flags,
    session: runtimeSession,
  });
};

const applyApiSession = (apiSession, fallbackStatus) => {
  runtimeSession = {
    sessionId: String(apiSession?.id || runtimeSession.sessionId || ''),
    eventCount: Number(apiSession?.eventCount ?? runtimeSession.eventCount),
    status: String(apiSession?.status || fallbackStatus),
    lastError: '',
  };
  return apiSession || null;
};

const broadcastRecordingState = async (nextState) => {
  isRecording = Boolean(nextState);
  const allowedOrigin = await resolveAllowedOrigin();
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map(async (tab) => {
      if (!tab.id || !tab.url || !/^https?:/i.test(tab.url)) {
        return;
      }
      try {
        // Ensure listener is present (tab opened before extension reload, etc.).
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content/content-bridge.js'],
        });
      } catch {
        // Restricted page or already injecting — ignore.
      }
      try {
        await chrome.tabs.sendMessage(tab.id, {
          type: MESSAGE.SET_RECORDING_STATE,
          isRecording,
          captureVisuals: captureVisualsEnabled,
          allowedOrigin,
        });
      } catch {
        // Content script is not injected on restricted pages.
      }
    }),
  );
};

/**
 * BL-2 — best-effort screenshot for "significant" events (see VISUAL_CAPTURE_RAW_TYPES).
 * Only the background service worker can call captureVisibleTab; never blocks/fails
 * recording on capture errors (rate limit, restricted page, devtools open, etc.).
 */
const attachScreenshotIfNeeded = async (event, sender) => {
  if (!captureVisualsEnabled || !VISUAL_CAPTURE_RAW_TYPES.includes(event?.rawType)) {
    return event;
  }

  const windowId = sender?.tab?.windowId;
  if (windowId === undefined) {
    return event;
  }

  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 50 });
    return dataUrl ? { ...event, screenshotBase64: dataUrl } : event;
  } catch {
    return event;
  }
};

const clearFlushTimer = () => {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
};

const flushPendingEvents = async ({ force = false } = {}) => {
  if (flushPromise) {
    return flushPromise;
  }

  if (!runtimeSession.sessionId || !pendingEvents.length) {
    return;
  }

  if (!force && !isRecording) {
    return;
  }

  const config = await readConfig();
  const batch = pendingEvents.splice(0, pendingEvents.length);
  let shouldReflush = false;

  flushPromise = (async () => {
    try {
      const response = await appendRecordingEvents({
        apiBaseUrl: config.apiBaseUrl,
        sessionId: runtimeSession.sessionId,
        events: batch,
      });
      applyApiSession(response?.session, runtimeSession.status);
      await persistRuntimeSession();
      // Events may have arrived while this flush was in flight — drain them.
      shouldReflush = pendingEvents.length > 0;
    } catch (error) {
      pendingEvents.unshift(...batch);
      runtimeSession.lastError = error?.message || 'Không gửi được event lên TCM';
      await persistRuntimeSession();
      throw error;
    } finally {
      flushPromise = null;
    }

    if (shouldReflush && runtimeSession.sessionId && (force || isRecording)) {
      if (force) {
        await flushPendingEvents({ force: true });
      } else {
        scheduleFlush();
      }
    }
  })();

  return flushPromise;
};

const scheduleFlush = () => {
  clearFlushTimer();

  flushTimer = setTimeout(() => {
    flushPendingEvents().catch(() => {
      // lastError already stored for popup display
    });
  }, EVENT_FLUSH_DEBOUNCE_MS);
};

const requireSessionStatus = (expectedStatus, actionLabel) => {
  if (!runtimeSession.sessionId) {
    throw new Error('Không có phiên ghi đang mở');
  }
  if (runtimeSession.status !== expectedStatus) {
    throw new Error(`Không thể ${actionLabel} khi trạng thái là ${runtimeSession.status || 'unknown'}`);
  }
};

const mutateSession = async ({ expectedStatus, actionLabel, apiCall, fallbackStatus, captureEnabled }) => {
  requireSessionStatus(expectedStatus, actionLabel);

  const config = await readConfig();
  if (expectedStatus === 'recording') {
    await flushPendingEvents({ force: true });
  }

  const response = await apiCall({
    apiBaseUrl: config.apiBaseUrl,
    sessionId: runtimeSession.sessionId,
  });

  applyApiSession(response?.session, fallbackStatus);
  await persistRuntimeSession();
  await broadcastRecordingState(captureEnabled);
  return response?.session || null;
};

const startApiRecording = async (configOverride = {}) => {
  const config = await saveConfig({
    ...(await readConfig()),
    ...configOverride,
  });

  if (!config.projectId) {
    throw new Error('Project ID là bắt buộc');
  }
  if (!config.baseUrl) {
    throw new Error('Base URL trang test là bắt buộc');
  }

  const response = await startRecordingSession({
    apiBaseUrl: config.apiBaseUrl,
    projectId: config.projectId,
    baseUrl: config.baseUrl,
    testCaseEntityId: config.testCaseEntityId,
  });

  applyApiSession(response?.session, 'recording');

  if (!runtimeSession.sessionId) {
    throw new Error('API start không trả về session id');
  }

  clearFlushTimer();
  pendingEvents = [];
  await persistRuntimeSession();
  await broadcastRecordingState(true);
};

const pauseApiRecording = () => mutateSession({
  expectedStatus: 'recording',
  actionLabel: 'tạm dừng',
  fallbackStatus: 'paused',
  captureEnabled: false,
  apiCall: pauseRecordingSession,
});

const resumeApiRecording = () => mutateSession({
  expectedStatus: 'paused',
  actionLabel: 'tiếp tục',
  fallbackStatus: 'recording',
  captureEnabled: true,
  apiCall: resumeRecordingSession,
});

const stopApiRecording = async () => {
  clearFlushTimer();

  if (!runtimeSession.sessionId) {
    await broadcastRecordingState(false);
    return null;
  }

  const config = await readConfig();
  await flushPendingEvents({ force: true });

  const response = await stopRecordingSession({
    apiBaseUrl: config.apiBaseUrl,
    sessionId: runtimeSession.sessionId,
  });

  applyApiSession(response?.session, 'ready_for_review');
  await persistRuntimeSession();
  await broadcastRecordingState(false);
  return response?.session || null;
};

const enqueueRecordedEvent = (work) => {
  const run = recordedEventChain.then(work, work);
  recordedEventChain = run.catch(() => {});
  return run;
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    switch (message?.type) {
      case MESSAGE.GET_RECORDING_STATE:
        sendResponse(await buildStateSnapshot());
        return;
      case MESSAGE.GET_CONFIG:
        sendResponse({ config: await readConfig() });
        return;
      case MESSAGE.SAVE_CONFIG:
        sendResponse({ config: await saveConfig(message.config || {}) });
        return;
      case MESSAGE.START_RECORDING:
        await startApiRecording(message.config || {});
        respondSessionOk(sendResponse, {
          isRecording: true,
          isPaused: false,
          sessionActive: true,
        });
        return;
      case MESSAGE.STOP_RECORDING:
        await stopApiRecording();
        respondSessionOk(sendResponse, {
          isRecording: false,
          isPaused: false,
          sessionActive: false,
        });
        return;
      case MESSAGE.PAUSE_RECORDING:
        await pauseApiRecording();
        respondSessionOk(sendResponse, {
          isRecording: false,
          isPaused: true,
          sessionActive: true,
        });
        return;
      case MESSAGE.RESUME_RECORDING:
        await resumeApiRecording();
        respondSessionOk(sendResponse, {
          isRecording: true,
          isPaused: false,
          sessionActive: true,
        });
        return;
      case MESSAGE.RECORDED_EVENT:
        if (isRecording && message.event) {
          const config = await readConfig();
          if (!isAllowedRecordingPageUrl(message.event.pageUrl, config.baseUrl)) {
            sendResponse({ ok: true, skipped: true, pendingEventCount: pendingEvents.length });
            return;
          }
          await enqueueRecordedEvent(async () => {
            const enrichedEvent = await attachScreenshotIfNeeded(message.event, sender);
            await appendLocalEvent(enrichedEvent);
            if (runtimeSession.sessionId) {
              pendingEvents.push(enrichedEvent);
              scheduleFlush();
            }
          });
        }
        sendResponse({ ok: true, pendingEventCount: pendingEvents.length });
        return;
      case MESSAGE.GET_LOCAL_EVENTS:
        sendResponse({ events: await readLocalEvents() });
        return;
      case MESSAGE.CLEAR_LOCAL_EVENTS:
        await writeLocalEvents([]);
        sendResponse({ ok: true });
        return;
      default:
        sendResponse({ ok: false });
    }
  })().catch(async (error) => {
    clearFlushTimer();
    runtimeSession.lastError = error?.message || 'Recording failed';
    await persistRuntimeSession();
    sendResponse({
      ok: false,
      error: runtimeSession.lastError,
      ...(await buildStateSnapshot()),
    });
  });

  return true;
});

const findControlPanelWindow = async () => {
  const stored = await chrome.storage.session.get(PANEL_WINDOW_KEY);
  const storedId = stored[PANEL_WINDOW_KEY];
  if (storedId) {
    try {
      return await chrome.windows.get(storedId);
    } catch {
      await chrome.storage.session.remove(PANEL_WINDOW_KEY);
    }
  }

  const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['popup'] });
  return windows.find((window) => {
    const tabUrl = window.tabs?.[0]?.url || '';
    return tabUrl === PANEL_URL || tabUrl.startsWith(`${PANEL_URL}?`);
  }) || null;
};

const closeControlPanelWindow = async () => {
  const existing = await findControlPanelWindow();
  if (existing?.id) {
    try {
      await chrome.windows.remove(existing.id);
    } catch {
      // Already closed.
    }
  }
  await chrome.storage.session.remove(PANEL_WINDOW_KEY);
};

const openControlPanelWindow = async () => {
  const existing = await findControlPanelWindow();
  if (existing?.id) {
    await chrome.windows.update(existing.id, { focused: true });
    await chrome.storage.session.set({ [PANEL_WINDOW_KEY]: existing.id });
    return;
  }

  const created = await chrome.windows.create({
    url: PANEL_URL,
    type: 'popup',
    width: 400,
    height: 700,
    focused: true,
  });

  if (created?.id) {
    await chrome.storage.session.set({ [PANEL_WINDOW_KEY]: created.id });
  }
};

// Chrome's default action popup closes on blur — use a dedicated window instead.
// Click the extension icon to open/close; recording continues even if the window is closed.
chrome.action.onClicked.addListener(async () => {
  const existing = await findControlPanelWindow();
  if (existing?.id) {
    await closeControlPanelWindow();
    return;
  }
  await openControlPanelWindow();
});

chrome.windows.onRemoved.addListener(async (windowId) => {
  const stored = await chrome.storage.session.get(PANEL_WINDOW_KEY);
  if (Number(stored[PANEL_WINDOW_KEY]) === Number(windowId)) {
    await chrome.storage.session.remove(PANEL_WINDOW_KEY);
  }
});

Promise.all([restoreRuntimeSession(), readConfig()]).then(async ([, config]) => {
  captureVisualsEnabled = config.captureVisuals;
  isRecording = runtimeSession.status === 'recording';
  if (isSessionLive()) {
    await broadcastRecordingState(isRecording);
  }
});
