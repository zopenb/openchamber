import { beforeEach, describe, expect, mock, test } from "bun:test"
import { togglePermissionAutoAccept } from "../../components/chat/permissionAutoAccept"

const storage = new Map<string, string>()
const createSessionCalls: Array<{
  title?: string
  directory: string | null
  parentID: string | null
  metadata?: unknown
  options?: {
    activateSession?: boolean
    expectedRuntimeKey?: string
    reconcileSession?: boolean
  }
}> = []
const permissionAutoAcceptCalls: Array<[string, boolean]> = []
const optimisticSendCalls: Array<{ sessionId: string; directory?: string | null }> = []
const reconcileCreatedSessionCalls: string[] = []
let activeRuntimeKey = "test-runtime"
let createdSessionDirectory: string | undefined
let creationGate: Promise<void> | null = null
let creationStarted: Promise<void> | null = null
let signalCreationStarted: (() => void) | null = null
let releaseCreation: (() => void) | null = null

const pauseSessionCreation = (): { started: Promise<void>; release: () => void } => {
  creationStarted = new Promise<void>((resolve) => {
    signalCreationStarted = resolve
  })
  creationGate = new Promise<void>((resolve) => {
    releaseCreation = resolve
  })
  return {
    started: creationStarted,
    release: () => releaseCreation?.(),
  }
}

const getMockCalls = (fn: unknown): unknown[][] => ((fn as { mock?: { calls: unknown[][] } }).mock?.calls ?? [])

mock.module("zustand", () => ({
  create: () => (initializer: (
    set: (patch: unknown | ((state: unknown) => unknown)) => void,
    get: () => unknown,
    api?: unknown,
  ) => Record<string, unknown>) => {
    let state: Record<string, unknown>
    const get = () => state
    const set = (patch: unknown | ((current: Record<string, unknown>) => unknown)) => {
      const next = typeof patch === "function" ? patch(state) : patch
      state = next && typeof next === "object" ? { ...state, ...(next as Record<string, unknown>) } : state
    }

    state = initializer(set, get, {
      setState: set,
      getState: get,
      getInitialState: get,
      subscribe: () => () => undefined,
    } as never)

    const store = ((selector?: (current: Record<string, unknown>) => unknown) => (
      typeof selector === "function" ? selector(state) : state
    )) as unknown as {
      getState: () => Record<string, unknown>
      setState: (patch: unknown | ((current: Record<string, unknown>) => unknown)) => void
      subscribe: () => () => void
    }

    store.getState = () => state
    store.setState = (patch) => set(patch)
    store.subscribe = () => () => undefined

    return store
  },
}))

const deferredStorage: Storage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storage.set(key, value)
  },
  removeItem: (key: string) => {
    storage.delete(key)
  },
  clear: () => {
    storage.clear()
  },
  key: (index: number) => Array.from(storage.keys())[index] ?? null,
  get length() {
    return storage.size
  },
}

mock.module("@/stores/utils/safeStorage", () => ({
  getDeferredSafeStorage: () => deferredStorage,
  createDeferredSafeJSONStorage: () => ({
    getItem: async () => null,
    setItem: async () => undefined,
    removeItem: async () => undefined,
  }),
}))

mock.module("@/lib/opencode/client", () => ({
  opencodeClient: {
    getDirectory: () => null,
    setDirectory: mock(() => undefined),
  },
}))

mock.module("@/stores/permissionStore", () => ({
  usePermissionStore: {
    getState: () => ({
      setSessionAutoAccept: mock(async (sessionId: string, enabled: boolean) => {
        permissionAutoAcceptCalls.push([sessionId, enabled])
      }),
    }),
  },
}))

mock.module("@/stores/useConfigStore", () => ({
  useConfigStore: {
    getState: () => ({
      currentAgentName: "agent-default",
      agents: [],
      activateDirectory: mock(async () => undefined),
      applyDefaultModelAgentSelection: mock(() => undefined),
    }),
  },
}))

mock.module("@/stores/useUIStore", () => ({
  useUIStore: {
    getState: () => ({
      sessionGoalDefaultBudgetEnabled: false,
      sessionGoalDefaultBudget: 0,
    }),
  },
}))

mock.module("@/stores/useSessionGoalArmStore", () => ({
  useSessionGoalArmStore: {
    getState: () => ({
      consume: () => ({ armed: false, objectiveOverride: null }),
    }),
  },
}))

mock.module("@/lib/sessionGoalActions", () => ({
  setSessionGoal: mock(async () => undefined),
}))

mock.module("@/lib/runtime-fetch", () => ({
  runtimeFetch: mock(async () => new Response()),
}))

mock.module("@/stores/useProjectsStore", () => ({
  useProjectsStore: {
    getState: () => ({
      projects: [],
      activeProjectId: null,
      getActiveProject: () => null,
    }),
  },
}))

mock.module("@/stores/useDirectoryStore", () => ({
  useDirectoryStore: {
    getState: () => ({
      currentDirectory: null,
      setDirectory: mock(() => undefined),
    }),
  },
}))

mock.module("@/stores/useGlobalSessionsStore", () => ({
  useGlobalSessionsStore: {
    getState: () => ({
      activeSessions: [],
      archivedSessions: [],
    }),
  },
  resolveGlobalSessionDirectory: () => null,
}))

mock.module("@/stores/useSessionFoldersStore", () => ({
  useSessionFoldersStore: {
    getState: () => ({
      addSessionToFolder: mock(() => undefined),
    }),
  },
}))

mock.module("@/stores/useCommandsStore", () => ({
  useCommandsStore: {
    getState: () => ({
      commands: [],
    }),
  },
}))

mock.module("@/stores/useSkillsStore", () => ({
  useSkillsStore: {
    getState: () => ({
      skills: [],
    }),
  },
}))

mock.module("@/components/ui", () => ({
  toast: {
    error: () => undefined,
    info: () => undefined,
    success: () => undefined,
  },
}))

mock.module("../selection-store", () => ({
  useSelectionStore: {
    getState: () => ({
      saveSessionModelSelection: () => undefined,
      saveSessionAgentSelection: () => undefined,
      saveAgentModelForSession: () => undefined,
      saveAgentModelVariantForSession: () => undefined,
      getSessionAgentSelection: () => null,
      getSessionModelSelection: () => null,
      getAgentModelForSession: () => null,
      getAgentModelVariantForSession: () => undefined,
    }),
  },
}))

mock.module("@/lib/runtime-switch", () => ({
  getRuntimeApiBaseUrl: () => "",
  getRuntimeKey: () => activeRuntimeKey,
  initializeRuntimeEndpoint: () => undefined,
  subscribeRuntimeEndpointChanged: () => () => undefined,
  switchRuntimeEndpoint: () => undefined,
}))

mock.module("@/lib/userSendAnimation", () => ({
  markPendingUserSendAnimation: () => undefined,
}))

mock.module("../sync-context", () => ({
  setActiveSession: () => undefined,
}))

mock.module("../notification-store", () => ({
  markSessionViewed: () => undefined,
}))

mock.module("../session-navigation", () => ({
  setSessionOpener: () => undefined,
}))

mock.module("../session-worktree-contract", () => ({
  getAttachedSessionDirectory: () => null,
}))

mock.module("../session-worktree-store", () => ({
  useSessionWorktreeStore: {
    getState: () => ({
      getAttachment: () => undefined,
      setAttachment: () => undefined,
      clearAttachment: () => undefined,
    }),
  },
}))

mock.module("../viewport-store", () => ({
  getViewportSessionMemory: () => null,
  viewportSessionKey: (sessionId: string) => sessionId,
  useViewportStore: {
    getState: () => ({
      updateViewportAnchor: mock(() => undefined),
      sessionMemoryState: new Map(),
    }),
    setState: () => undefined,
  },
}))

mock.module("../input-store", () => ({
  useInputStore: {
    getState: () => ({
      clearAttachedFiles: () => undefined,
      setPendingInputText: () => undefined,
      addRestoredAttachment: () => undefined,
    }),
  },
}))

mock.module("../sync-refs", () => ({
  getDirectoryState: () => null,
  getSyncSessions: () => [],
  getSyncMessages: () => [],
  getSyncParts: () => [],
  getAllSyncSessions: () => [],
  getSyncSessionDirectory: () => null,
}))

mock.module("../session-actions", () => ({
  createSession: mock(async (
    title: string | undefined,
    directory: string | null,
    parentID: string | null,
    metadata?: unknown,
    options?: {
      activateSession?: boolean
      expectedRuntimeKey?: string
      reconcileSession?: boolean
    },
  ) => {
    createSessionCalls.push({ title, directory, parentID, metadata, options })
    signalCreationStarted?.()
    await creationGate
    return { id: "ses_issue_2039", directory: createdSessionDirectory ?? directory }
  }),
  reconcileCreatedSession: mock((session: { id: string }) => {
    reconcileCreatedSessionCalls.push(session.id)
    return true
  }),
  deleteSession: mock(async () => true),
  deleteSessions: mock(async () => ({ deletedIds: [], failedIds: [] })),
  archiveSession: mock(async () => true),
  archiveSessions: mock(async () => ({ archivedIds: [], failedIds: [] })),
  unarchiveSession: mock(async () => true),
  unarchiveSessions: mock(async () => ({ restoredIds: [], failedIds: [] })),
  updateSessionTitle: mock(async () => undefined),
  shareSession: mock(async () => undefined),
  unshareSession: mock(async () => undefined),
  optimisticSend: mock(async (input: { sessionId: string; directory?: string | null }) => {
    optimisticSendCalls.push({ sessionId: input.sessionId, directory: input.directory })
  }),
  refetchSessionMessages: mock(async () => undefined),
  revertToMessage: mock(async () => undefined),
  unrevertSession: mock(async () => undefined),
  forkFromMessage: mock(async () => undefined),
  fetchMessagesForSession: mock(async () => undefined),
  getSessionLastAssistantModel: () => null,
  patchSessionMetadata: mock(async () => undefined),
  abortCurrentOperation: mock(async () => undefined),
}))

const { materializeOpenDraftSession, useSessionUIStore } = await import("../session-ui-store")

describe("issue 2039 draft auto-accept", () => {
  test("toggles draft state before a session exists", () => {
    const setDraftPermissionAutoAcceptEnabled = mock(() => undefined)
    const setSessionAutoAccept = mock(async () => undefined)
    const onOpenSessionFirst = mock(() => undefined)
    const onToggleFailed = mock(() => undefined)

    togglePermissionAutoAccept({
      permissionScopeSessionId: null,
      newSessionDraftOpen: true,
      draftPermissionAutoAcceptEnabled: false,
      permissionAutoAcceptEnabled: false,
      setDraftPermissionAutoAcceptEnabled,
      setSessionAutoAccept,
      onOpenSessionFirst,
      onToggleFailed,
    })

    expect(getMockCalls(setDraftPermissionAutoAcceptEnabled).length).toBe(1)
    expect(getMockCalls(setDraftPermissionAutoAcceptEnabled)[0]).toEqual([true])
    expect(getMockCalls(setSessionAutoAccept).length).toBe(0)
    expect(getMockCalls(onOpenSessionFirst).length).toBe(0)
    expect(getMockCalls(onToggleFailed).length).toBe(0)
  })

  test("guards the toggle when no draft is open", () => {
    const setDraftPermissionAutoAcceptEnabled = mock(() => undefined)
    const setSessionAutoAccept = mock(async () => undefined)
    const onOpenSessionFirst = mock(() => undefined)
    const onToggleFailed = mock(() => undefined)

    togglePermissionAutoAccept({
      permissionScopeSessionId: null,
      newSessionDraftOpen: false,
      draftPermissionAutoAcceptEnabled: false,
      permissionAutoAcceptEnabled: false,
      setDraftPermissionAutoAcceptEnabled,
      setSessionAutoAccept,
      onOpenSessionFirst,
      onToggleFailed,
    })

    expect(getMockCalls(setDraftPermissionAutoAcceptEnabled).length).toBe(0)
    expect(getMockCalls(setSessionAutoAccept).length).toBe(0)
    expect(getMockCalls(onOpenSessionFirst).length).toBe(1)
    expect(getMockCalls(onToggleFailed).length).toBe(0)
  })

  beforeEach(() => {
    storage.clear()
    createSessionCalls.length = 0
    permissionAutoAcceptCalls.length = 0
    optimisticSendCalls.length = 0
    reconcileCreatedSessionCalls.length = 0
    activeRuntimeKey = "test-runtime"
    createdSessionDirectory = undefined
    creationGate = null
    creationStarted = null
    signalCreationStarted = null
    releaseCreation = null

    useSessionUIStore.setState({
      currentSessionId: null,
      currentSessionDirectory: null,
      newSessionDraft: {
        open: false,
        directoryOverride: null,
        parentID: null,
      },
    })
  })

  test("stores auto-accept in the draft and applies it when the session materializes", async () => {
    useSessionUIStore.getState().openNewSessionDraft()

    expect(useSessionUIStore.getState().newSessionDraft.permissionAutoAcceptEnabled).toBe(false)

    useSessionUIStore.getState().setDraftPermissionAutoAcceptEnabled(true)

    expect(useSessionUIStore.getState().newSessionDraft.permissionAutoAcceptEnabled).toBe(true)

    const result = await materializeOpenDraftSession({
      providerID: "provider",
      modelID: "model",
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(result?.sessionId).toBe("ses_issue_2039")
    expect(createSessionCalls).toHaveLength(1)
    expect(createSessionCalls[0]?.options).toEqual({
      activateSession: false,
      expectedRuntimeKey: "test-runtime",
      reconcileSession: false,
    })
    expect(permissionAutoAcceptCalls).toEqual([["ses_issue_2039", true]])
    expect(useSessionUIStore.getState().currentSessionId).toBe("ses_issue_2039")
  })

  test("does not apply draft auto-accept after the draft is closed", async () => {
    useSessionUIStore.getState().openNewSessionDraft()
    useSessionUIStore.getState().setDraftPermissionAutoAcceptEnabled(true)
    useSessionUIStore.getState().closeNewSessionDraft()

    expect(useSessionUIStore.getState().newSessionDraft.open).toBe(false)
    expect(useSessionUIStore.getState().newSessionDraft.permissionAutoAcceptEnabled === undefined).toBe(true)

    const result = await materializeOpenDraftSession({
      providerID: "provider",
      modelID: "model",
    })

    expect(result).toBeNull()
    expect(createSessionCalls).toHaveLength(0)
    expect(permissionAutoAcceptCalls).toHaveLength(0)
  })

  test("uses the server-authoritative directory after worktree session creation", async () => {
    createdSessionDirectory = "/canonical/worktree"
    useSessionUIStore.getState().openNewSessionDraft({
      directoryOverride: "/requested/worktree",
    })

    const result = await materializeOpenDraftSession({
      providerID: "provider",
      modelID: "model",
    })

    expect(createSessionCalls[0]?.directory).toBe("/requested/worktree")
    expect(result?.directory).toBe("/canonical/worktree")
    expect(useSessionUIStore.getState().currentSessionDirectory).toBe("/canonical/worktree")
  })

  test("routes the session by the canonical directory, not the requested worktree path", async () => {
    createdSessionDirectory = "/canonical/worktree"
    useSessionUIStore.getState().openNewSessionDraft({
      directoryOverride: "/requested/worktree",
    })

    const created = await materializeOpenDraftSession({
      providerID: "provider",
      modelID: "model",
    })
    const sessionId = created?.sessionId ?? ""

    // The worktree attachment still holds the path this client asked for. The
    // directory every send, queue key, and confirmation lookup is routed by
    // must be the canonical one the server returned.
    useSessionUIStore.getState().setWorktreeMetadata(sessionId, {
      path: "/requested/worktree",
      projectDirectory: "/repo",
      branch: "feature",
      label: "feature",
    })

    expect(useSessionUIStore.getState().getDirectoryForSession(sessionId)).toBe("/canonical/worktree")
  })

  test("keeps a captured draft send on its new canonical session after selection changes", async () => {
    createdSessionDirectory = "/canonical/alpha"
    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: "/requested/alpha" })
    const capturedDraft = useSessionUIStore.getState().newSessionDraft
    const gate = pauseSessionCreation()

    const send = useSessionUIStore.getState().sendMessage(
      "draft message",
      "provider",
      "model",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { draftSnapshot: capturedDraft },
    )
    await gate.started
    useSessionUIStore.getState().setCurrentSession("existing-session", "/projects/beta")
    gate.release()
    await send

    expect(optimisticSendCalls).toEqual([
      { sessionId: "ses_issue_2039", directory: "/canonical/alpha" },
    ])
    expect(useSessionUIStore.getState().currentSessionId).toBe("existing-session")
    expect(useSessionUIStore.getState().currentSessionDirectory).toBe("/projects/beta")
  })

  test("does not close or activate over a newer draft when an older draft finishes", async () => {
    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: "/projects/alpha" })
    const capturedDraft = useSessionUIStore.getState().newSessionDraft
    const gate = pauseSessionCreation()

    const materialize = materializeOpenDraftSession({
      providerID: "provider",
      modelID: "model",
    }, capturedDraft)
    await gate.started
    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: "/projects/beta" })
    const newerDraft = useSessionUIStore.getState().newSessionDraft
    gate.release()
    await materialize

    expect(useSessionUIStore.getState().currentSessionId).toBeNull()
    expect(useSessionUIStore.getState().newSessionDraft.open).toBe(true)
    expect(useSessionUIStore.getState().newSessionDraft.directoryOverride).toBe("/projects/beta")
    expect(useSessionUIStore.getState().newSessionDraft.draftToken).toBe(newerDraft.draftToken)
    expect(useSessionUIStore.getState().newSessionDraft.draftToken).not.toBe(capturedDraft.draftToken)
  })

  test("creates a captured draft session only once across concurrent materialization", async () => {
    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: "/projects/alpha" })
    const capturedDraft = useSessionUIStore.getState().newSessionDraft
    const gate = pauseSessionCreation()

    const first = materializeOpenDraftSession({
      providerID: "provider",
      modelID: "model",
    }, capturedDraft)
    await gate.started
    const second = materializeOpenDraftSession({
      providerID: "provider",
      modelID: "model",
    }, capturedDraft)
    gate.release()

    const [firstResult, secondResult] = await Promise.all([first, second])

    expect(firstResult?.sessionId).toBe("ses_issue_2039")
    expect(secondResult?.sessionId).toBe("ses_issue_2039")
    expect(createSessionCalls).toHaveLength(1)
    expect(reconcileCreatedSessionCalls).toEqual(["ses_issue_2039"])
  })

  test("reconciles a cached materialization after returning to its runtime", async () => {
    activeRuntimeKey = "runtime-a"
    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: "/projects/alpha" })
    const capturedDraft = useSessionUIStore.getState().newSessionDraft
    const gate = pauseSessionCreation()

    const materialize = materializeOpenDraftSession({
      providerID: "provider",
      modelID: "model",
    }, capturedDraft, "runtime-a")
    await gate.started

    useSessionUIStore.getState().prepareForRuntimeSwitch()
    activeRuntimeKey = "runtime-b"
    useSessionUIStore.getState().restoreForRuntimeSwitch()
    gate.release()
    const staleResult = await materialize

    expect(staleResult?.sessionId).toBe("ses_issue_2039")
    expect(createSessionCalls).toHaveLength(1)
    expect(reconcileCreatedSessionCalls).toHaveLength(0)
    expect(useSessionUIStore.getState().currentSessionId).toBeNull()

    useSessionUIStore.getState().prepareForRuntimeSwitch()
    activeRuntimeKey = "runtime-a"
    useSessionUIStore.getState().restoreForRuntimeSwitch()
    const reconciledResult = await materializeOpenDraftSession({
      providerID: "provider",
      modelID: "model",
    }, capturedDraft, "runtime-a")

    expect(reconciledResult).toBe(staleResult)
    expect(createSessionCalls).toHaveLength(1)
    expect(reconcileCreatedSessionCalls).toEqual(["ses_issue_2039"])
    expect(useSessionUIStore.getState().currentSessionId).toBe("ses_issue_2039")
  })
})
