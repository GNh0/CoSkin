// @ts-check
import { errors, localizedFailure } from "./error-messages.js";
import { MEDIA_LIMITS } from "../core/media-limits.js";
/**
 * The part of the renderer Controller that talks to the host. Replies are host JSON.
 * @typedef {{ request(op: string, data?: object): Promise<any> }} HostRequester
 * @typedef {HostRequester & { summary?: Pick<import("../core/contracts.ts").LibrarySummary, "themes"> }} LibraryRequester
 */
/** @typedef {{ token: string, length: number, chunkBytes?: number, mime?: string }} TransferHandle */
// The Korean locale shows a validation failure's own message, so supply one.
const transferInvalid = { code: "validation", message: errors.ko.validation };
const CHUNK_BYTES = 24 * 1024;
const LARGE_CHUNK_BYTES = 256 * 1024;
const transferChunkBytes = (chunkBytes = CHUNK_BYTES) => {
  if (chunkBytes !== CHUNK_BYTES && chunkBytes !== LARGE_CHUNK_BYTES)
    throw new Error(localizedFailure(transferInvalid));
  return chunkBytes;
};
/** @param {Uint8Array} bytes */
const base64Bytes = (bytes) => {
  let binary = "";
  for (let index = 0; index < bytes.length; index += CHUNK_BYTES)
    binary += String.fromCharCode(
      ...bytes.subarray(index, index + CHUNK_BYTES),
    );
  return btoa(binary);
};

/** @param {AbortSignal | null | undefined} [signal] */
export function throwIfAborted(signal) {
  if (signal?.aborted)
    throw (
      signal.reason || new DOMException("Operation cancelled", "AbortError")
    );
}

/**
 * @param {HostRequester} controller
 * @param {TransferHandle} handle
 * @param {AbortSignal} [signal]
 */
export async function downloadBytes(
  controller,
  { token, length, chunkBytes },
  signal,
) {
  try {
    if (
      !Number.isSafeInteger(length) ||
      length < 1 ||
      length > MEDIA_LIMITS.transferBytes
    )
      throw new Error(localizedFailure(transferInvalid));
    chunkBytes = transferChunkBytes(chunkBytes);
    throwIfAborted(signal);
    const bytes = new Uint8Array(length);
    for (let offset = 0; offset < length; offset += chunkBytes) {
      throwIfAborted(signal);
      const { data } = await controller.request("transfer-read", {
        token,
        offset,
      });
      throwIfAborted(signal);
      const binary = atob(data);
      if (binary.length !== Math.min(chunkBytes, length - offset))
        throw new Error(localizedFailure(transferInvalid));
      for (let index = 0; index < binary.length; index++)
        bytes[offset + index] = binary.charCodeAt(index);
    }
    return bytes;
  } finally {
    await controller.request("transfer-cancel", { token }).catch(() => {});
  }
}

/**
 * @param {HostRequester} controller
 * @param {Blob} file
 * @param {string} operation
 */
export async function uploadFile(controller, file, operation) {
  if (
    !Number.isSafeInteger(file.size) ||
    file.size < 1 ||
    file.size > MEDIA_LIMITS.transferBytes
  )
    throw new Error(localizedFailure(transferInvalid));
  const { token, chunkBytes } = await controller.request("transfer-begin", {
    length: file.size,
    chunkBytes:
      file.size > MEDIA_LIMITS.bytes ? LARGE_CHUNK_BYTES : CHUNK_BYTES,
  });
  try {
    const size = transferChunkBytes(chunkBytes);
    for (let offset = 0; offset < file.size; offset += size) {
      const bytes = new Uint8Array(
        await file.slice(offset, offset + size).arrayBuffer(),
      );
      const data = base64Bytes(bytes);
      await controller.request("transfer-append", { token, offset, data });
    }
    return await controller.request(operation, { token });
  } finally {
    await controller.request("transfer-cancel", { token }).catch(() => {});
  }
}

// Videos can become a native Blob without a second whole-file typed array.
/**
 * @param {HostRequester} controller
 * @param {TransferHandle} handle
 * @param {AbortSignal} [signal]
 */
export async function downloadBlob(controller, {token, length, chunkBytes, mime}, signal) {
  try {
    if (!Number.isSafeInteger(length) || length < 1 || length > MEDIA_LIMITS.transferBytes)
      throw new Error(localizedFailure(transferInvalid));
    chunkBytes = transferChunkBytes(chunkBytes);
    const parts = [];
    for (let offset = 0; offset < length; offset += chunkBytes) {
      throwIfAborted(signal);
      const {data} = await controller.request("transfer-read", {token, offset});
      throwIfAborted(signal);
      const binary = atob(data);
      if (binary.length !== Math.min(chunkBytes, length - offset))
        throw new Error(localizedFailure(transferInvalid));
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
      parts.push(bytes);
    }
    throwIfAborted(signal);
    return new Blob(parts, {type: mime});
  } finally { await controller.request("transfer-cancel", {token}).catch(() => {}); }
}
