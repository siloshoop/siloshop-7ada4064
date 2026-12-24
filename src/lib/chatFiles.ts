import { supabase } from "@/integrations/supabase/client";

export const CHAT_BUCKET = "chat-files";
export const MAX_CHAT_FILE_BYTES = 10 * 1024 * 1024;

export const ALLOWED_CHAT_MIME = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/plain",
  "text/csv",
];

export interface ChatAttachmentInput {
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  width?: number | null;
  height?: number | null;
}

export interface ChatAttachment extends ChatAttachmentInput {
  id: string;
  kind: "image" | "file";
}

/** Client-side image compression (max 1600px, JPEG q0.82) before upload. */
export const compressChatImage = (
  file: File,
): Promise<{ file: File; width: number; height: number }> =>
  new Promise((resolve) => {
    if (!file.type.startsWith("image/") || file.type === "image/gif") {
      resolve({ file, width: 0, height: 0 });
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const maxSide = 1600;
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        URL.revokeObjectURL(url);
        resolve({ file, width: img.width, height: img.height });
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      canvas.toBlob(
        (blob) => {
          URL.revokeObjectURL(url);
          if (!blob || blob.size >= file.size) {
            resolve({ file, width: img.width, height: img.height });
            return;
          }
          const out = new File(
            [blob],
            file.name.replace(/\.[^.]+$/, "") + ".jpg",
            { type: "image/jpeg" },
          );
          resolve({ file: out, width: w, height: h });
        },
        "image/jpeg",
        0.82,
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({ file, width: 0, height: 0 });
    };
    img.src = url;
  });

const safeName = (name: string) =>
  name.replace(/[^\w.\-\u0600-\u06FF]+/g, "_").slice(-80);

/** Uploads files into the private chat bucket under `<conversationId>/`. */
export const uploadChatFiles = async (
  conversationId: string,
  files: File[],
): Promise<{ attachments: ChatAttachmentInput[]; errors: string[] }> => {
  const attachments: ChatAttachmentInput[] = [];
  const errors: string[] = [];

  for (const raw of files) {
    if (!ALLOWED_CHAT_MIME.includes(raw.type)) {
      errors.push(`${raw.name}: نوع ملف غير مدعوم`);
      continue;
    }
    const { file, width, height } = await compressChatImage(raw);
    if (file.size > MAX_CHAT_FILE_BYTES) {
      errors.push(`${raw.name}: الحجم يتجاوز 10 ميغابايت`);
      continue;
    }
    const path = `${conversationId}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeName(file.name)}`;
    const { error } = await supabase.storage
      .from(CHAT_BUCKET)
      .upload(path, file, { contentType: file.type, upsert: false });
    if (error) {
      const msg = /row-level security|Unauthorized|AccessDenied/i.test(error.message)
        ? "لا تملك صلاحية الرفع في هذه المحادثة"
        : error.message || "تعذر الرفع";
      errors.push(`${raw.name}: ${msg}`);
      continue;
    }
    attachments.push({
      storage_path: path,
      file_name: file.name,
      mime_type: file.type,
      size_bytes: file.size,
      width: width || null,
      height: height || null,
    });
  }

  return { attachments, errors };
};

const isLegacyUrl = (pathOrUrl: string) => /^https?:\/\//.test(pathOrUrl);

/**
 * Reads a private chat file with the signed-in account. Access is checked by the
 * server on every read, so no shareable link exists that could outlive the
 * account's access (suspension, leaving the conversation).
 */
export const downloadChatFile = async (path: string): Promise<Blob | null> => {
  if (!path || isLegacyUrl(path)) return null;
  const { data, error } = await supabase.storage.from(CHAT_BUCKET).download(path);
  if (error || !data || !data.size) return null;
  return data;
};

// In-page picture addresses (blob:), usable only inside this open page.
const pictureCache = new Map<string, Promise<string | null>>();

/** Address for showing a chat picture: an in-page copy, or the raw legacy public URL. */
export const getChatImageUrl = (pathOrUrl: string): Promise<string | null> => {
  if (!pathOrUrl) return Promise.resolve(null);
  if (isLegacyUrl(pathOrUrl)) return Promise.resolve(pathOrUrl);
  let pending = pictureCache.get(pathOrUrl);
  if (!pending) {
    pending = downloadChatFile(pathOrUrl).then((blob) => {
      if (!blob) {
        pictureCache.delete(pathOrUrl);
        return null;
      }
      return URL.createObjectURL(blob);
    });
    pictureCache.set(pathOrUrl, pending);
  }
  return pending;
};

/** Forget loaded pictures (sign-out), so nothing stays readable in the page. */
export const clearChatFileCache = () => {
  for (const pending of pictureCache.values()) {
    void pending.then((url) => url && URL.revokeObjectURL(url));
  }
  pictureCache.clear();
};

// Loaded pictures never follow a previous account in the same open page.
supabase.auth?.onAuthStateChange?.((event) => {
  if (event === "SIGNED_OUT") clearChatFileCache();
});

export const formatBytes = (bytes: number) => {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};
