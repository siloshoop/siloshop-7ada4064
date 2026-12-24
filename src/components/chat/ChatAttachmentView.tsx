import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { FileText, Download, Loader2 } from "lucide-react";
import { downloadChatFile, getChatImageUrl, formatBytes, type ChatAttachment } from "@/lib/chatFiles";
import { exportFile } from "@/lib/exportFile";
import { externalLinkTarget } from "@/lib/externalLinks";
import { useToast } from "@/hooks/use-toast";

const isLegacyUrl = (value: string) => /^https?:\/\//.test(value);

/**
 * Renders a private chat attachment. Files are read with the signed-in account
 * each time, so there is no link that keeps working after access is removed.
 */
const ChatAttachmentView = ({ attachment }: { attachment: ChatAttachment }) => {
  const { toast } = useToast();
  const isImage = attachment.kind === "image" || attachment.mime_type?.startsWith("image/");
  const legacy = isLegacyUrl(attachment.storage_path);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isImage) return;
    let active = true;
    getChatImageUrl(attachment.storage_path).then((u) => {
      if (!active) return;
      if (u) setUrl(u);
      else setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [attachment.storage_path, isImage]);

  /** Reads the file again with the current account and hands it to the device. */
  const saveFile = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const blob = await downloadChatFile(attachment.storage_path);
      if (!blob) throw new Error("unavailable");
      await exportFile(blob, attachment.file_name || "file", attachment.mime_type || blob.type);
    } catch {
      toast({ title: "تعذر فتح المرفق", description: "حاول مرة أخرى", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  if (failed) {
    return <p className="text-xs opacity-70">تعذر تحميل المرفق</p>;
  }

  if (isImage) {
    if (!url) {
      return (
        <div className="flex h-16 items-center justify-center rounded-md bg-background/30">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      );
    }
    const picture = (
      <img
        src={url}
        alt={attachment.file_name}
        loading="lazy"
        className="max-h-64 w-auto max-w-full rounded-md object-cover"
      />
    );
    // The app's WebView cannot open an in-page picture in another window, so it
    // hands the picture to the phone instead.
    if (Capacitor.isNativePlatform() && !legacy) {
      return (
        <button type="button" onClick={saveFile} disabled={busy} className="block" aria-label={attachment.file_name}>
          {picture}
        </button>
      );
    }
    return (
      <a href={url} target={legacy ? externalLinkTarget() : "_blank"} rel="noopener noreferrer" className="block">
        {picture}
      </a>
    );
  }

  const fileRow = (
    <>
      <FileText className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-start">{attachment.file_name}</span>
      <span className="text-xs opacity-70">{formatBytes(attachment.size_bytes)}</span>
      {busy ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Download className="h-4 w-4 shrink-0" />}
    </>
  );
  const rowClass = "flex w-full items-center gap-2 rounded-md bg-background/30 px-3 py-2 text-sm hover:bg-background/50";

  if (legacy) {
    return (
      <a href={attachment.storage_path} target={externalLinkTarget()} rel="noopener noreferrer" className={rowClass}>
        {fileRow}
      </a>
    );
  }

  return (
    <button type="button" onClick={saveFile} disabled={busy} className={rowClass}>
      {fileRow}
    </button>
  );
};

export default ChatAttachmentView;
