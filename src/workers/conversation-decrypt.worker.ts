/// <reference lib="webworker" />
import {
  decryptSnapshotPayload,
  deriveLegacyConversationKey,
  importConversationKey,
  type EncryptedSnapshot,
} from "@/lib/conversation-crypto";

type Conversation = {
  id: string;
  title: string;
  messages: unknown[];
  createdAt: number;
  updatedAt: number;
};

type DecryptRequest = {
  requestId?: number;
  raw: string;
  keyBytes: ArrayBuffer;
  legacyKeyMaterial: string;
  legacySalt: string;
};

self.onmessage = async (event: MessageEvent<DecryptRequest>) => {
  const { requestId, raw, keyBytes, legacyKeyMaterial, legacySalt } = event.data;
  try {
    const parsed = JSON.parse(raw) as EncryptedSnapshot | Conversation[];
    if (Array.isArray(parsed)) {
      self.postMessage({ requestId, ok: true, conversations: parsed, revision: 0 });
      return;
    }

    const conversations = await decryptSnapshotPayload<unknown>(
      parsed,
      await importConversationKey(keyBytes, ["decrypt"]),
      () => deriveLegacyConversationKey(legacyKeyMaterial, legacySalt),
    );
    self.postMessage({
      requestId,
      ok: true,
      conversations,
      revision: parsed.revision ?? 0,
    });
  } catch (error) {
    self.postMessage({
      requestId,
      ok: false,
      error: error instanceof Error ? error.message : "decrypt failed",
    });
  }
};

export {};
