import { invoke } from "@tauri-apps/api/core";
import type { Conversation } from "@/modules/chat/chat-types";
import { isLockedProjectId, stripLockedConversations } from "@/modules/projects/locked-project-registry";
import {
  base64ToBytes,
  decryptSnapshotPayload,
  deriveLegacyConversationKey,
  encryptConversationsPayload,
  importConversationKey,
  toArrayBuffer,
  type EncryptedSnapshot,
} from "@/lib/conversation-crypto";
import DecryptWorker from "@/workers/conversation-decrypt.worker?worker";
import EncryptWorker from "@/workers/conversation-encrypt.worker?worker";

const STORAGE_KEY = "veyra.conversations";
const INDEX_STORAGE_KEY = "veyra.conversation-index";
const ITEM_STORAGE_PREFIX = "veyra.conversation-item.";
const LEGACY_KEY_MATERIAL = "veyra-local-conversation-storage-v1";
const LEGACY_KEY_SALT = "veyra-conversations";
const KEY_BYTES = 32;
const SAVE_DEBOUNCE_MS = 500;

export type ConversationIndexEntry = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  projectId?: string;
  modelId?: string;
  projectPath?: string;
  hasAgentSession?: boolean;
};

type ConversationSnapshotCandidates = {
  primary: string | null;
  backup: string | null;
  primaryError?: string | null;
  backupError?: string | null;
};

type DecodedPayload<T> = {
  data: T;
  revision: number;
};

export type ConversationStorageIssue = {
  severity: "warning" | "error";
  message: string;
};

let encryptionKeyPromise: Promise<CryptoKey> | null = null;
let decryptWorker: Worker | null = null;
let encryptWorker: Worker | null = null;
let workerRequestCounter = 0;

let saveQueue: Promise<void> = Promise.resolve();
let pendingSnapshot: Conversation[] | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

let indexSaveQueue: Promise<void> = Promise.resolve();
let pendingIndex: ConversationIndexEntry[] | null = null;
let indexDebounceTimer: ReturnType<typeof setTimeout> | null = null;

const itemSaveQueues = new Map<string, Promise<void>>();
const pendingItems = new Map<string, Conversation>();
const itemDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

let lastRevision = 0;
let storageIssue: ConversationStorageIssue | null = null;
let writesBlockedForRecovery = false;
const storageIssueListeners = new Set<() => void>();

export function toConversationIndexEntry(conversation: Conversation): ConversationIndexEntry {
  return {
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    ...(conversation.projectId ? { projectId: conversation.projectId } : {}),
    ...(conversation.agentSession?.model ? { modelId: conversation.agentSession.model } : {}),
    ...(conversation.agentSession?.projectPath ? { projectPath: conversation.agentSession.projectPath } : {}),
    ...(conversation.agentSession ? { hasAgentSession: true } : {}),
  };
}

function setStorageIssue(issue: ConversationStorageIssue | null): void {
  if (
    storageIssue?.severity === issue?.severity &&
    storageIssue?.message === issue?.message
  ) {
    return;
  }
  storageIssue = issue;
  for (const listener of storageIssueListeners) listener();
}

export function getConversationStorageIssue(): ConversationStorageIssue | null {
  return storageIssue;
}

export function subscribeConversationStorageIssue(listener: () => void): () => void {
  storageIssueListeners.add(listener);
  return () => storageIssueListeners.delete(listener);
}

async function loadKeyBytes(): Promise<ArrayBuffer> {
  const encoded = await invoke<string>("load_or_create_conversation_key");
  const bytes = base64ToBytes(encoded);
  if (bytes.byteLength !== KEY_BYTES) {
    throw new Error("The OS credential vault returned an invalid conversation key.");
  }
  return toArrayBuffer(bytes);
}

async function getEncryptionKey(): Promise<CryptoKey> {
  encryptionKeyPromise ??= loadKeyBytes()
    .then((bytes) => importConversationKey(bytes, ["encrypt", "decrypt"]))
    .catch((error) => {
      encryptionKeyPromise = null;
      throw error;
    });
  return encryptionKeyPromise;
}

function getDecryptWorker(): Worker {
  decryptWorker ??= new DecryptWorker();
  return decryptWorker;
}

function getEncryptWorker(): Worker {
  encryptWorker ??= new EncryptWorker();
  return encryptWorker;
}

export function terminateDecryptWorker(): void {
  decryptWorker?.terminate();
  decryptWorker = null;
}

export function terminateEncryptWorker(): void {
  encryptWorker?.terminate();
  encryptWorker = null;
}

function parseSnapshot(raw: string): EncryptedSnapshot | unknown[] {
  const parsed: unknown = JSON.parse(raw);
  if (Array.isArray(parsed)) return parsed;
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as EncryptedSnapshot).version !== "number" ||
    typeof (parsed as EncryptedSnapshot).iv !== "string" ||
    typeof (parsed as EncryptedSnapshot).data !== "string"
  ) {
    throw new Error("Conversation snapshot has an invalid envelope.");
  }
  const snapshot = parsed as EncryptedSnapshot;
  if (snapshot.version >= 2) {
    if (
      typeof snapshot.revision !== "number" ||
      !Number.isSafeInteger(snapshot.revision) ||
      snapshot.revision < 0
    ) {
      throw new Error("Conversation snapshot has an invalid revision.");
    }
  }
  return snapshot;
}

async function decryptPayloadOnMainThread<T>(raw: string): Promise<DecodedPayload<T>> {
  const parsed = parseSnapshot(raw);
  if (Array.isArray(parsed)) return { data: parsed as unknown as T, revision: 0 };

  return {
    data: await decryptSnapshotPayload<T>(
      parsed,
      await getEncryptionKey(),
      () => deriveLegacyConversationKey(LEGACY_KEY_MATERIAL, LEGACY_KEY_SALT),
    ),
    revision: parsed.revision ?? 0,
  };
}

async function decryptPayload<T>(raw: string): Promise<DecodedPayload<T>> {
  try {
    const keyBytes = await loadKeyBytes();
    const worker = getDecryptWorker();
    const requestId = ++workerRequestCounter;
    return await new Promise<DecodedPayload<T>>((resolve, reject) => {
      const handler = (
        event: MessageEvent<{
          requestId?: number;
          ok: boolean;
          conversations?: T;
          revision?: number;
          error?: string;
        }>,
      ) => {
        if (event.data.requestId !== undefined && event.data.requestId !== requestId) return;
        worker.removeEventListener("message", handler);
        if (event.data.ok && event.data.conversations !== undefined) {
          resolve({
            data: event.data.conversations,
            revision: event.data.revision ?? 0,
          });
          return;
        }
        reject(new Error(event.data.error ?? "Conversation decryption failed."));
      };
      worker.addEventListener("message", handler);
      worker.postMessage(
        {
          requestId,
          raw,
          keyBytes,
          legacyKeyMaterial: LEGACY_KEY_MATERIAL,
          legacySalt: LEGACY_KEY_SALT,
        },
        [keyBytes],
      );
    });
  } catch {
    return decryptPayloadOnMainThread<T>(raw);
  }
}

function nextRevision(): number {
  lastRevision = Math.max(Date.now(), lastRevision + 1);
  return lastRevision;
}

async function encryptPayloadOnMainThread(
  payload: unknown,
  revision: number,
): Promise<string> {
  return encryptConversationsPayload(payload, await getEncryptionKey(), revision);
}

async function encryptPayload(payload: unknown): Promise<string> {
  const revision = nextRevision();
  try {
    const keyBytes = await loadKeyBytes();
    const worker = getEncryptWorker();
    const requestId = ++workerRequestCounter;
    return await new Promise<string>((resolve, reject) => {
      const handler = (
        event: MessageEvent<{ requestId?: number; ok: boolean; snapshot?: string; error?: string }>,
      ) => {
        if (event.data.requestId !== undefined && event.data.requestId !== requestId) return;
        worker.removeEventListener("message", handler);
        if (event.data.ok && event.data.snapshot) {
          resolve(event.data.snapshot);
          return;
        }
        reject(new Error(event.data.error ?? "Conversation encryption failed."));
      };
      worker.addEventListener("message", handler);
      worker.postMessage({ requestId, conversations: payload, keyBytes, revision }, [keyBytes]);
    });
  } catch {
    return encryptPayloadOnMainThread(payload, revision);
  }
}

function readEmergency(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function removeEmergency(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // A stale emergency copy is harmless because revisions are compared on load.
  }
}

async function loadFromCandidates<T>(
  command: string,
  commandArgs: Record<string, unknown> | undefined,
  emergencyKey: string,
  options: { emptyValue: T; allowMissing?: boolean },
): Promise<{ data: T; found: boolean }> {
  let candidates: ConversationSnapshotCandidates = {
    primary: null,
    backup: null,
    primaryError: null,
    backupError: null,
  };
  let primaryReadError: unknown = null;

  try {
    candidates = await invoke<ConversationSnapshotCandidates>(command, commandArgs);
  } catch (error) {
    primaryReadError = error;
  }

  const emergency = readEmergency(emergencyKey);

  const sources = [
    { name: "primary", raw: candidates.primary, priority: 3 },
    { name: "backup", raw: candidates.backup, priority: 2 },
    { name: "emergency", raw: emergency, priority: 1 },
  ].filter((source): source is { name: string; raw: string; priority: number } =>
    Boolean(source.raw),
  );

  if (sources.length === 0) {
    const candidateReadError =
      candidates.primaryError ?? candidates.backupError ?? primaryReadError;
    if (candidateReadError) {
      writesBlockedForRecovery = true;
      const message = `Veyra could not read conversation storage: ${
        candidateReadError instanceof Error
          ? candidateReadError.message
          : String(candidateReadError)
      }`;
      setStorageIssue({ severity: "error", message });
      throw new Error(message);
    }
    if (!options.allowMissing) {
      writesBlockedForRecovery = false;
      setStorageIssue(null);
    }
    return { data: options.emptyValue, found: false };
  }

  const valid: Array<{
    name: string;
    priority: number;
    decoded: DecodedPayload<T>;
  }> = [];
  const invalidSources: string[] = [
    ...(candidates.primaryError ? ["primary"] : []),
    ...(candidates.backupError ? ["backup"] : []),
  ];
  for (const source of sources) {
    try {
      valid.push({
        name: source.name,
        priority: source.priority,
        decoded: await decryptPayload<T>(source.raw),
      });
    } catch {
      invalidSources.push(source.name);
    }
  }

  if (valid.length === 0) {
    writesBlockedForRecovery = true;
    const message =
      "Veyra found conversation data but could not decrypt or validate any copy. The files were left untouched for recovery.";
    setStorageIssue({ severity: "error", message });
    throw new Error(message);
  }

  valid.sort(
    (left, right) =>
      right.decoded.revision - left.decoded.revision ||
      right.priority - left.priority,
  );
  const selected = valid[0];
  writesBlockedForRecovery = false;
  lastRevision = Math.max(lastRevision, selected.decoded.revision);

  if (selected.name !== "primary") {
    setStorageIssue({
      severity: "warning",
      message: `Veyra recovered conversations from ${selected.name} storage because it was the newest valid copy. The next successful save will repair primary storage.`,
    });
  } else if (invalidSources.length > 0) {
    setStorageIssue({
      severity: "warning",
      message: `Conversations loaded from primary storage, but the ${invalidSources.join(
        " and ",
      )} copy could not be validated. The next save will replace it.`,
    });
  } else {
    setStorageIssue(null);
  }

  return { data: selected.decoded.data, found: true };
}

async function writeEncryptedTarget(
  payload: unknown,
  invokeWrite: (encrypted: string) => Promise<void>,
  emergencyKey: string,
): Promise<void> {
  if (writesBlockedForRecovery) {
    setStorageIssue({
      severity: "error",
      message:
        "Conversation saving is paused to avoid overwriting data that could not be recovered. Keep the existing files and resolve the credential or corruption problem first.",
    });
    return;
  }
  try {
    const encrypted = await encryptPayload(payload);
    try {
      await invokeWrite(encrypted);
      removeEmergency(emergencyKey);
      setStorageIssue(null);
    } catch (primaryError) {
      try {
        localStorage.setItem(emergencyKey, encrypted);
        setStorageIssue({
          severity: "warning",
          message:
            "Veyra could not write the primary conversation file. Your latest chats were saved to emergency browser storage; keep the app open until primary storage is available.",
        });
      } catch (fallbackError) {
        setStorageIssue({
          severity: "error",
          message: `Veyra could not save conversations to primary or emergency storage: ${
            fallbackError instanceof Error
              ? fallbackError.message
              : String(primaryError)
          }`,
        });
      }
    }
  } catch (error) {
    setStorageIssue({
      severity: "error",
      message: `Veyra could not encrypt conversations for saving: ${
        error instanceof Error ? error.message : String(error)
      }`,
    });
  }
}

// ── Indexed Store API ───────────────────────────────────────────────────────

function stripLockedIndexEntries(entries: ConversationIndexEntry[]): ConversationIndexEntry[] {
  return entries.filter((entry) => !isLockedProjectId(entry.projectId));
}

async function writeConversationIndex(entries: ConversationIndexEntry[]): Promise<void> {
  const shared = stripLockedIndexEntries(entries);
  await writeEncryptedTarget(
    shared,
    (encrypted) => invoke("save_conversation_index", { indexJson: encrypted }),
    INDEX_STORAGE_KEY,
  );
}

async function writeConversationItem(conversation: Conversation): Promise<void> {
  if (isLockedProjectId(conversation.projectId)) return;
  await writeEncryptedTarget(
    conversation,
    (encrypted) => invoke("save_conversation_item", { id: conversation.id, itemJson: encrypted }),
    `${ITEM_STORAGE_PREFIX}${conversation.id}`,
  );
}

function queuePendingIndexSave(): void {
  indexSaveQueue = indexSaveQueue
    .catch(() => undefined)
    .then(async () => {
      let entries = pendingIndex;
      pendingIndex = null;
      if (!entries) return;
      await writeConversationIndex(entries);
      while (pendingIndex) {
        entries = pendingIndex;
        pendingIndex = null;
        await writeConversationIndex(entries);
      }
    });
}

export function saveConversationIndex(entries: ConversationIndexEntry[]): Promise<void> {
  pendingIndex = entries;
  if (indexDebounceTimer !== null) clearTimeout(indexDebounceTimer);
  indexDebounceTimer = setTimeout(() => {
    indexDebounceTimer = null;
    queuePendingIndexSave();
  }, SAVE_DEBOUNCE_MS);
  return indexSaveQueue;
}

function queuePendingItemSave(id: string): void {
  const prev = itemSaveQueues.get(id) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      let item = pendingItems.get(id);
      pendingItems.delete(id);
      if (!item) return;
      await writeConversationItem(item);
      while (pendingItems.has(id)) {
        item = pendingItems.get(id);
        pendingItems.delete(id);
        if (item) await writeConversationItem(item);
      }
    });
  itemSaveQueues.set(id, next);
}

export function saveConversationItem(conversation: Conversation): Promise<void> {
  if (isLockedProjectId(conversation.projectId)) return Promise.resolve();
  const { id } = conversation;
  pendingItems.set(id, conversation);
  const existingTimer = itemDebounceTimers.get(id);
  if (existingTimer !== undefined) clearTimeout(existingTimer);
  itemDebounceTimers.set(
    id,
    setTimeout(() => {
      itemDebounceTimers.delete(id);
      queuePendingItemSave(id);
    }, SAVE_DEBOUNCE_MS),
  );
  return itemSaveQueues.get(id) ?? Promise.resolve();
}

export async function loadConversationItem(id: string): Promise<Conversation | null> {
  const result = await loadFromCandidates<Conversation | null>(
    "load_conversation_item",
    { id },
    `${ITEM_STORAGE_PREFIX}${id}`,
    { emptyValue: null, allowMissing: true },
  );
  return result.found ? result.data : null;
}

export async function deleteConversationItem(id: string): Promise<void> {
  const timer = itemDebounceTimers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    itemDebounceTimers.delete(id);
  }
  pendingItems.delete(id);
  removeEmergency(`${ITEM_STORAGE_PREFIX}${id}`);
  try {
    await invoke("delete_conversation_item", { id });
  } catch {
    // Best-effort cleanup if item was never written to disk.
  }
}

export async function clearConversationItems(): Promise<void> {
  for (const timer of itemDebounceTimers.values()) clearTimeout(timer);
  itemDebounceTimers.clear();
  pendingItems.clear();
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(ITEM_STORAGE_PREFIX)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    // Ignore localStorage access errors in non-browser tests.
  }
  await invoke("clear_conversation_items");
}

export async function loadConversationIndex(): Promise<{
  entries: ConversationIndexEntry[];
  importedLegacy: boolean;
}> {
  const indexResult = await loadFromCandidates<ConversationIndexEntry[]>(
    "load_conversation_index",
    undefined,
    INDEX_STORAGE_KEY,
    { emptyValue: [], allowMissing: true },
  );
  if (indexResult.found) {
    return {
      entries: stripLockedIndexEntries(indexResult.data),
      importedLegacy: false,
    };
  }

  // One-time import from legacy monolithic `conversations.json` snapshot.
  const legacyResult = await loadFromCandidates<Conversation[]>(
    "load_conversation_snapshots",
    undefined,
    STORAGE_KEY,
    { emptyValue: [], allowMissing: false },
  );
  if (!legacyResult.found || legacyResult.data.length === 0) {
    return { entries: [], importedLegacy: false };
  }

  const shared = stripLockedConversations(legacyResult.data);
  const entries = shared.map(toConversationIndexEntry);
  for (const conversation of shared) {
    await writeConversationItem(conversation);
  }
  await writeConversationIndex(entries);
  removeEmergency(STORAGE_KEY);
  try {
    await invoke("mark_legacy_conversations_imported");
  } catch {
    // Non-fatal if legacy file was only in emergency storage or already moved.
  }
  return { entries, importedLegacy: true };
}

// ── Legacy Snapshot API (kept for compatibility & recovery tests) ───────────

async function writeConversationSnapshot(conversations: Conversation[]): Promise<void> {
  const shared = stripLockedConversations(conversations);
  await writeEncryptedTarget(
    shared,
    (encrypted) => invoke("save_conversations", { conversationsJson: encrypted }),
    STORAGE_KEY,
  );
}

function queuePendingSave(): void {
  saveQueue = saveQueue
    .catch(() => undefined)
    .then(async () => {
      let snapshot = pendingSnapshot;
      pendingSnapshot = null;
      if (!snapshot) return;
      await writeConversationSnapshot(snapshot);
      while (pendingSnapshot) {
        snapshot = pendingSnapshot;
        pendingSnapshot = null;
        await writeConversationSnapshot(snapshot);
      }
    });
}

export function saveConversationSnapshot(conversations: Conversation[]): Promise<void> {
  pendingSnapshot = conversations;
  if (debounceTimer !== null) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    queuePendingSave();
  }, SAVE_DEBOUNCE_MS);
  return saveQueue;
}

export async function flushConversationSave(): Promise<void> {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
    queuePendingSave();
  }
  if (indexDebounceTimer !== null) {
    clearTimeout(indexDebounceTimer);
    indexDebounceTimer = null;
    queuePendingIndexSave();
  }
  for (const [id, timer] of itemDebounceTimers.entries()) {
    clearTimeout(timer);
    itemDebounceTimers.delete(id);
    queuePendingItemSave(id);
  }
  await Promise.all([
    saveQueue.catch(() => undefined),
    indexSaveQueue.catch(() => undefined),
    ...[...itemSaveQueues.values()].map((q) => q.catch(() => undefined)),
  ]);
}

export async function loadConversationSnapshot(): Promise<Conversation[]> {
  const result = await loadFromCandidates<Conversation[]>(
    "load_conversation_snapshots",
    undefined,
    STORAGE_KEY,
    { emptyValue: [], allowMissing: false },
  );
  return result.data;
}
