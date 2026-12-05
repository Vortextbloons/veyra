/// <reference lib="webworker" />
import {
  encryptConversationsPayload,
  importConversationKey,
} from "@/lib/conversation-crypto";

type EncryptRequest = {
  requestId?: number;
  conversations: unknown;
  keyBytes: ArrayBuffer;
  revision: number;
};

self.onmessage = async (event: MessageEvent<EncryptRequest>) => {
  const { requestId, conversations, keyBytes, revision } = event.data;
  try {
    const key = await importConversationKey(keyBytes, ["encrypt"]);
    self.postMessage({
      requestId,
      ok: true,
      snapshot: await encryptConversationsPayload(conversations, key, revision),
    });
  } catch (error) {
    self.postMessage({
      requestId,
      ok: false,
      error: error instanceof Error ? error.message : "encrypt failed",
    });
  }
};

export {};
