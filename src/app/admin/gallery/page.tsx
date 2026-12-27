"use client";

import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import Image from "next/image";
import Link from "next/link";
import { useFirestoreCollection } from "@/hooks/useFirestoreCollection";
import { useFirestoreDoc } from "@/hooks/useFirestoreDoc";
import { db } from "@/lib/firebase";
import { doc, setDoc, deleteDoc, writeBatch } from "firebase/firestore";
import type { GalleryItem, GallerySettings, DriveBridgeFile } from "@/lib/data";
import {
  swapCollectionOrder,
  extractDriveFileId,
  isDriveFolderInput,
  getDriveGalleryImageUrl,
  getDriveImageFallbackUrls,
  getDriveViewUrl,
  GOOGLE_DRIVE_GALLERY_FOLDER,
  GOOGLE_APPS_SCRIPT_BRIDGE_CODE,
  isValidAppsScriptUrl,
  fetchDriveFolderImages,
  mergeGalleryItems,
} from "@/lib/data";
import toast from "react-hot-toast";
import {
  Camera,
  Save,
  X,
  Edit2,
  Trash2,
  ArrowUp,
  ArrowDown,
  Eye,
  EyeOff,
  ExternalLink,
  FolderOpen,
  CheckCircle2,
  AlertCircle,
  ImageIcon,
  Loader2,
  Settings2,
  Copy,
  Check,
  Plus,
} from "lucide-react";

function AdminResilientImage({
  fileIdOrUrl,
  alt,
  width = 800,
  fillMode = false,
}: {
  fileIdOrUrl: string;
  alt: string;
  width?: number;
  fillMode?: boolean;
}) {
  const candidates = useMemo(
    () => getDriveImageFallbackUrls(fileIdOrUrl, width),
    [fileIdOrUrl, width]
  );
  const [urlIndex, setUrlIndex] = useState(0);
  const [failedAll, setFailedAll] = useState(false);

  const activeSrc = candidates[urlIndex] || "";

  if (!activeSrc || failedAll) {
    return (
      <div className="p-4 text-center space-y-1 text-amber-600 dark:text-amber-400">
        <AlertCircle className="w-5 h-5 mx-auto" />
        <p className="text-xs leading-snug">
          Unable to load image. Check Drive sharing permissions.
        </p>
      </div>
    );
  }

  if (fillMode) {
    return (
      <Image
        src={activeSrc}
        alt={alt}
        fill
        referrerPolicy="no-referrer"
        sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
        className="object-cover transition-transform duration-300 group-hover:scale-105"
        onError={() => {
          if (urlIndex + 1 < candidates.length) {
            setUrlIndex((prev) => prev + 1);
          } else {
            setFailedAll(true);
          }
        }}
      />
    );
  }

  return (
    <Image
      src={activeSrc}
      alt={alt}
      width={width}
      height={Math.round(width * 0.75)}
      referrerPolicy="no-referrer"
      sizes="(max-width: 1024px) 100vw, 33vw"
      className="w-full h-auto max-h-64 object-contain"
      onError={() => {
        if (urlIndex + 1 < candidates.length) {
          setUrlIndex((prev) => prev + 1);
        } else {
          setFailedAll(true);
        }
      }}
    />
  );
}

export default function AdminGalleryPage() {
  const { data: dbGallery, loading: dbLoading } =
    useFirestoreCollection<GalleryItem>("gallery");
  const { data: settings, loading: settingsLoading } =
    useFirestoreDoc<GallerySettings>("gallery_settings", "main");

  // Add / Edit Modal State
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [driveUrl, setDriveUrl] = useState("");
  const [description, setDescription] = useState("");
  const [date, setDate] = useState("");
  const [isHidden, setIsHidden] = useState(false);
  const [formLoading, setFormLoading] = useState(false);

  // Google Drive Auto-Sync State
  const [driveFiles, setDriveFiles] = useState<DriveBridgeFile[]>([]);
  const [driveSyncing, setDriveSyncing] = useState(false);
  const [autoSavingDrive, setAutoSavingDrive] = useState(false);
  const [showBridgeSetup, setShowBridgeSetup] = useState(false);
  const [bridgeUrlInput, setBridgeUrlInput] = useState("");
  const [savingBridge, setSavingBridge] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);

  // Guards against duplicate auto-writes and rapid focus re-fetches
  const autoSyncedIdsRef = useRef<Set<string>>(new Set());
  const lastDriveFetchAtRef = useRef<number>(0);

  // Preview Modal State
  const [previewItem, setPreviewItem] = useState<GalleryItem | null>(null);

  const activeBridgeUrl = useMemo(() => {
    return (
      settings?.bridgeUrl?.trim() ||
      process.env.NEXT_PUBLIC_GALLERY_BRIDGE_URL?.trim() ||
      ""
    );
  }, [settings?.bridgeUrl]);

  useEffect(() => {
    if (settings?.bridgeUrl) {
      setBridgeUrlInput(settings.bridgeUrl);
    } else if (process.env.NEXT_PUBLIC_GALLERY_BRIDGE_URL) {
      setBridgeUrlInput(process.env.NEXT_PUBLIC_GALLERY_BRIDGE_URL);
    }
  }, [settings?.bridgeUrl]);

  const loadFromDriveBridge = useCallback(async (urlToFetch: string) => {
    if (!urlToFetch || !isValidAppsScriptUrl(urlToFetch)) return;

    lastDriveFetchAtRef.current = Date.now();
    setDriveSyncing(true);
    try {
      const files = await fetchDriveFolderImages(urlToFetch);
      setDriveFiles(files);
    } catch (err) {
      console.warn("Failed to fetch Drive folder:", err);
    } finally {
      setDriveSyncing(false);
    }
  }, []);

  // Automatically fetch Drive folder on load and when returning to this tab
  useEffect(() => {
    if (settingsLoading || !activeBridgeUrl) return;

    void loadFromDriveBridge(activeBridgeUrl);

    const handleWindowFocus = () => {
      if (Date.now() - lastDriveFetchAtRef.current > 15_000) {
        void loadFromDriveBridge(activeBridgeUrl);
      }
    };

    window.addEventListener("focus", handleWindowFocus);
    return () => {
      window.removeEventListener("focus", handleWindowFocus);
    };
  }, [activeBridgeUrl, settingsLoading, loadFromDriveBridge]);

  const sortedDbGallery = useMemo(() => {
    return [...dbGallery].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }, [dbGallery]);

  // Combined list of Firestore items + live Google Drive folder items
  const allGalleryItems = useMemo(() => {
    return mergeGalleryItems(sortedDbGallery, driveFiles, true);
  }, [sortedDbGallery, driveFiles]);

  const unsavedDriveItems = useMemo(() => {
    return allGalleryItems.filter((item) => item.fromDriveOnly);
  }, [allGalleryItems]);

  // Automatically upload newly detected Drive photos to Firestore as public
  // using the Drive image title as caption/description (no manual button needed)
  useEffect(() => {
    if (dbLoading || settingsLoading || driveSyncing) return;

    const pendingItems = unsavedDriveItems.filter(
      (item) => item.fileId && !autoSyncedIdsRef.current.has(item.fileId)
    );
    if (pendingItems.length === 0) return;

    pendingItems.forEach((item) => autoSyncedIdsRef.current.add(item.fileId));

    const autoSave = async () => {
      setAutoSavingDrive(true);
      try {
        const batch = writeBatch(db);
        const existingMaxOrder =
          sortedDbGallery.length > 0
            ? Math.max(...sortedDbGallery.map((g) => g.order ?? 0))
            : -1;

        pendingItems.forEach((item, index) => {
          const docRef = doc(db, "gallery", item.fileId);
          batch.set(docRef, {
            fileId: item.fileId.slice(0, 128),
            driveUrl: getDriveViewUrl(item.fileId).slice(0, 512),
            description: (item.description || "").trim().slice(0, 1000),
            date: (item.date || "").trim().slice(0, 60),
            isHidden: false,
            order: existingMaxOrder + 1 + index,
            createdAt: (item.createdAt || new Date().toISOString()).slice(0, 64),
          });
        });

        await batch.commit();
        toast.success(
          `Added ${pendingItems.length} new Drive photo${pendingItems.length > 1 ? "s" : ""} to gallery`
        );
      } catch (err: unknown) {
        pendingItems.forEach((item) =>
          autoSyncedIdsRef.current.delete(item.fileId)
        );
        const msg = err instanceof Error ? err.message : String(err);
        toast.error(`Auto-sync failed: ${msg}`);
      } finally {
        setAutoSavingDrive(false);
      }
    };

    void autoSave();
  }, [
    dbLoading,
    settingsLoading,
    driveSyncing,
    unsavedDriveItems,
    sortedDbGallery,
  ]);

  // Close open modals on Escape
  useEffect(() => {
    if (!editorOpen && !previewItem) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setEditorOpen(false);
        setPreviewItem(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [editorOpen, previewItem]);

  const isFolderUrl = isDriveFolderInput(driveUrl);
  const extractedId = extractDriveFileId(driveUrl);

  const closeEditor = () => {
    setEditorOpen(false);
    setEditingId(null);
    setDriveUrl("");
    setDescription("");
    setDate("");
    setIsHidden(false);
  };

  const handleOpenAdd = () => {
    setEditingId(null);
    setDriveUrl("");
    setDescription("");
    setDate("");
    setIsHidden(false);
    setEditorOpen(true);
  };

  const handleEdit = (item: GalleryItem) => {
    setEditingId(item.id);
    setDriveUrl(item.driveUrl || item.fileId || "");
    setDescription(item.description || "");
    setDate(item.date || "");
    setIsHidden(Boolean(item.isHidden));
    setEditorOpen(true);
  };

  const handleSaveBridgeSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = bridgeUrlInput.trim();
    if (trimmed && !isValidAppsScriptUrl(trimmed)) {
      toast.error(
        "Please enter a valid Google Apps Script Web App URL (https://script.google.com/macros/s/.../exec)."
      );
      return;
    }

    setSavingBridge(true);
    try {
      await setDoc(
        doc(db, "gallery_settings", "main"),
        {
          bridgeUrl: trimmed,
          folderUrl: GOOGLE_DRIVE_GALLERY_FOLDER,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
      toast.success("Drive settings saved!");
      if (trimmed) {
        await loadFromDriveBridge(trimmed);
      } else {
        setDriveFiles([]);
      }
      setShowBridgeSetup(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`Failed to save Drive settings: ${msg}`);
    } finally {
      setSavingBridge(false);
    }
  };

  const handleCopyAppsScript = async () => {
    try {
      await navigator.clipboard.writeText(GOOGLE_APPS_SCRIPT_BRIDGE_CODE);
      setCopiedScript(true);
      toast.success("Apps Script copied to clipboard!");
      setTimeout(() => setCopiedScript(false), 2500);
    } catch {
      toast.error("Could not copy automatically. Please copy the code manually.");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!extractedId) {
      toast.error("Please enter a valid Google Drive image link or file ID.");
      return;
    }

    setFormLoading(true);
    try {
      const normalizedViewUrl = getDriveViewUrl(extractedId);
      const existingItem = sortedDbGallery.find(
        (g) => g.id === editingId || g.fileId === extractedId
      );

      const targetDocId =
        editingId && !editingId.startsWith("drive_")
          ? editingId
          : existingItem?.id || extractedId;

      const maxOrder =
        sortedDbGallery.length > 0
          ? Math.max(...sortedDbGallery.map((g) => g.order ?? 0))
          : -1;

      await setDoc(doc(db, "gallery", targetDocId), {
        fileId: extractedId.slice(0, 128),
        driveUrl: normalizedViewUrl.slice(0, 512),
        description: description.trim().slice(0, 1000),
        date: date.trim().slice(0, 60),
        isHidden,
        order:
          existingItem?.order !== undefined ? existingItem.order : maxOrder + 1,
        createdAt: (existingItem?.createdAt || new Date().toISOString()).slice(
          0,
          64
        ),
      });

      toast.success(
        existingItem || (editingId && !editingId.startsWith("drive_"))
          ? "Photo updated!"
          : "Photo added to gallery!"
      );
      closeEditor();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`Error saving photo: ${msg}`);
    } finally {
      setFormLoading(false);
    }
  };

  const handleToggleVisibility = async (item: GalleryItem) => {
    try {
      const targetDocId = item.fromDriveOnly ? item.fileId : item.id;
      const maxOrder =
        sortedDbGallery.length > 0
          ? Math.max(...sortedDbGallery.map((g) => g.order ?? 0))
          : -1;

      await setDoc(doc(db, "gallery", targetDocId), {
        fileId: item.fileId.slice(0, 128),
        driveUrl: getDriveViewUrl(item.fileId || item.driveUrl).slice(0, 512),
        description: (item.description || "").trim().slice(0, 1000),
        date: (item.date || "").trim().slice(0, 60),
        isHidden: !item.isHidden,
        order: item.order ?? maxOrder + 1,
        createdAt: (item.createdAt || new Date().toISOString()).slice(0, 64),
      });
      toast.success(
        !item.isHidden ? "Photo set to Private" : "Photo is now Public"
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`Failed to update visibility: ${msg}`);
    }
  };

  const handleDelete = async (item: GalleryItem) => {
    if (item.fromDriveOnly) {
      toast.error(
        "This photo is synced from Google Drive. Set it to Private to hide it, or remove it from Google Drive."
      );
      return;
    }

    if (
      !confirm(
        "Remove this photo from gallery? If it is still in your Google Drive folder, set it to Private instead or delete it from Drive."
      )
    ) {
      return;
    }

    try {
      if (item.fileId) {
        autoSyncedIdsRef.current.add(item.fileId);
      }
      await deleteDoc(doc(db, "gallery", item.id));
      toast.success("Photo removed!");
      if (editingId === item.id) closeEditor();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`Failed to delete: ${msg}`);
    }
  };

  const handleMove = async (index: number, direction: "up" | "down") => {
    if (unsavedDriveItems.length > 0 || autoSavingDrive) return;
    try {
      await swapCollectionOrder("gallery", sortedDbGallery, index, direction);
    } catch {
      toast.error("Failed to reorder gallery.");
    }
  };

  const isSyncBusy = driveSyncing || autoSavingDrive;

  if (dbLoading) {
    return (
      <div className="font-modern-sans p-8 text-sm text-muted-foreground flex items-center gap-2.5">
        <Loader2 className="w-4 h-4 animate-spin text-primary" />
        Loading gallery...
      </div>
    );
  }

  return (
    <div className="font-modern-sans space-y-7">
      {/* Clean Minimal Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-border/50">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground flex items-center gap-2.5">
              <Camera className="w-6 h-6 text-primary" />
              Gallery
            </h1>
            <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-muted text-muted-foreground">
              {allGalleryItems.length}
            </span>
            {isSyncBusy && (
              <span className="inline-flex items-center gap-1.5 text-xs text-primary">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Auto-syncing Drive...
              </span>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            Photos uploaded to Google Drive appear automatically using their filename as caption.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleOpenAdd}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 transition-opacity cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Add Photo
          </button>

          <a
            href={GOOGLE_DRIVE_GALLERY_FOLDER}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-border/60 bg-card hover:bg-accent text-sm text-foreground transition-colors"
          >
            <FolderOpen className="w-4 h-4 text-primary" />
            Drive Folder
          </a>

          <Link
            href="/gallery"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-border/60 bg-card hover:bg-accent text-sm text-foreground transition-colors"
          >
            <Eye className="w-4 h-4 text-primary" />
            View Live
          </Link>

          <button
            type="button"
            onClick={() => setShowBridgeSetup((prev) => !prev)}
            className={`p-2 rounded-xl border transition-colors cursor-pointer ${
              showBridgeSetup
                ? "border-primary bg-primary/10 text-primary"
                : "border-border/60 bg-card hover:bg-accent text-muted-foreground hover:text-foreground"
            }`}
            title="Google Drive Auto-Sync Settings"
            aria-label="Google Drive Auto-Sync Settings"
          >
            <Settings2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Collapsible Drive Bridge Settings */}
      {showBridgeSetup && (
        <div className="p-5 sm:p-6 rounded-2xl border border-border/70 bg-card/60 space-y-5 animate-in fade-in slide-in-from-top-2 duration-200">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-foreground">
                Google Drive Auto-Sync Settings
              </h2>
              <p className="text-sm text-muted-foreground leading-relaxed">
                Connected Drive images upload automatically with their file title as caption. Update your Apps Script if filenames aren&apos;t appearing yet.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowBridgeSetup(false)}
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
              aria-label="Close settings"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-foreground">
                  1. Apps Script Code
                </span>
                <button
                  type="button"
                  onClick={handleCopyAppsScript}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:opacity-90 transition-opacity cursor-pointer"
                >
                  {copiedScript ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy Code
                    </>
                  )}
                </button>
              </div>
              <pre className="p-3.5 rounded-xl bg-muted/60 border border-border/60 text-[11px] font-mono text-muted-foreground overflow-x-auto max-h-48">
                {GOOGLE_APPS_SCRIPT_BRIDGE_CODE}
              </pre>
            </div>

            <form
              onSubmit={handleSaveBridgeSettings}
              className="flex flex-col justify-between gap-4"
            >
              <div className="space-y-2.5">
                <label className="block text-xs font-semibold text-foreground">
                  2. Apps Script Web App URL
                </label>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Deploy the script at{" "}
                  <a
                    href="https://script.google.com"
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary underline"
                  >
                    script.google.com
                  </a>{" "}
                  as a Web App (Execute as: Me, Access: Anyone) and paste the URL below.
                </p>
                <input
                  type="url"
                  value={bridgeUrlInput}
                  onChange={(e) => setBridgeUrlInput(e.target.value)}
                  placeholder="https://script.google.com/macros/s/.../exec"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-background border border-border/60 focus:border-primary focus:outline-none text-sm"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingBridge}
                  className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 transition-opacity inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {savingBridge ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4" />
                  )}
                  Save Settings
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Gallery Grid */}
      {allGalleryItems.length === 0 ? (
        <div className="p-12 rounded-2xl border border-dashed border-border/80 bg-card/30 text-center space-y-3">
          <div className="w-11 h-11 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mx-auto">
            <ImageIcon className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <p className="text-base font-medium text-foreground">
              No photos in your gallery yet
            </p>
            <p className="text-sm text-muted-foreground max-w-md mx-auto">
              Upload images to your Google Drive folder to add them automatically, or click Add Photo above.
            </p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {allGalleryItems.map((item, idx) => {
            const fileIdentifier = item.fileId || item.driveUrl;
            const viewUrl = getDriveViewUrl(fileIdentifier);

            return (
              <div
                key={item.id}
                className={`rounded-2xl border overflow-hidden flex flex-col transition-all ${
                  item.isHidden
                    ? "border-border/40 bg-muted/20 opacity-75"
                    : "border-border/60 bg-card/50 hover:border-border"
                }`}
              >
                {/* Thumbnail */}
                <button
                  type="button"
                  onClick={() => setPreviewItem(item)}
                  className="relative w-full aspect-[4/3] bg-muted/40 overflow-hidden group cursor-pointer flex items-center justify-center"
                  title="Preview photo"
                >
                  {fileIdentifier ? (
                    <AdminResilientImage
                      key={fileIdentifier}
                      fileIdOrUrl={fileIdentifier}
                      alt={item.description || "Gallery photo"}
                      width={600}
                      fillMode
                    />
                  ) : (
                    <ImageIcon className="w-7 h-7 text-muted-foreground/60" />
                  )}

                  {item.isHidden && (
                    <span className="absolute top-2.5 left-2.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-black/65 text-amber-300 backdrop-blur-sm">
                      Private
                    </span>
                  )}
                </button>

                {/* Caption & Date */}
                <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                  <div className="space-y-1">
                    {item.description ? (
                      <p className="text-sm text-foreground leading-snug line-clamp-2">
                        {item.description}
                      </p>
                    ) : (
                      <p className="text-sm text-muted-foreground/70 italic">
                        No caption
                      </p>
                    )}
                    {item.date && (
                      <p className="text-xs text-muted-foreground">{item.date}</p>
                    )}
                  </div>

                  {/* Simple Action Row */}
                  <div className="pt-2.5 border-t border-border/40 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => handleToggleVisibility(item)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                        item.isHidden
                          ? "bg-amber-500/15 text-amber-600 dark:text-amber-400 hover:bg-amber-500/25"
                          : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20"
                      }`}
                      title={
                        item.isHidden
                          ? "Make Public on gallery"
                          : "Make Private (hide from gallery)"
                      }
                    >
                      {item.isHidden ? (
                        <>
                          <EyeOff className="w-3.5 h-3.5" />
                          Private
                        </>
                      ) : (
                        <>
                          <Eye className="w-3.5 h-3.5" />
                          Public
                        </>
                      )}
                    </button>

                    <div className="flex items-center gap-0.5">
                      {!item.fromDriveOnly && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleMove(idx, "up")}
                            disabled={
                              idx === 0 ||
                              unsavedDriveItems.length > 0 ||
                              autoSavingDrive
                            }
                            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-30 transition-colors cursor-pointer"
                            title="Move earlier"
                            aria-label="Move earlier"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMove(idx, "down")}
                            disabled={
                              idx === allGalleryItems.length - 1 ||
                              unsavedDriveItems.length > 0 ||
                              autoSavingDrive
                            }
                            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-30 transition-colors cursor-pointer"
                            title="Move later"
                            aria-label="Move later"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => handleEdit(item)}
                        className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors cursor-pointer"
                        title="Edit caption & details"
                        aria-label="Edit caption and details"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>

                      <a
                        href={viewUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                        title="Open in Google Drive"
                        aria-label="Open in Google Drive"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>

                      {!item.fromDriveOnly && (
                        <button
                          type="button"
                          onClick={() => handleDelete(item)}
                          className="p-1.5 rounded-lg text-muted-foreground hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
                          title="Delete photo"
                          aria-label="Delete photo"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Clean Add / Edit Photo Modal */}
      {editorOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={editingId ? "Edit photo" : "Add photo"}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs"
          onClick={closeEditor}
        >
          <form
            onSubmit={handleSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl bg-background border border-border/80 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            <div className="px-5 py-4 border-b border-border/50 flex items-center justify-between">
              <h2 className="text-base font-semibold text-foreground">
                {editingId ? "Edit Photo" : "Add Photo"}
              </h2>
              <button
                type="button"
                onClick={closeEditor}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              {extractedId && (
                <div className="rounded-xl overflow-hidden bg-muted/40 border border-border/50 flex items-center justify-center min-h-36">
                  <AdminResilientImage
                    key={extractedId}
                    fileIdOrUrl={extractedId}
                    alt="Photo preview"
                    width={800}
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                  Caption / Description
                </label>
                <textarea
                  rows={3}
                  maxLength={1000}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Write a caption for this photo..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-background border border-border/70 focus:border-primary focus:outline-none text-sm leading-relaxed"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                  Date (Optional)
                </label>
                <input
                  type="text"
                  maxLength={60}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  placeholder="e.g., Oct 2026"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-background border border-border/70 focus:border-primary focus:outline-none text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                  Google Drive Image Link or File ID *
                </label>
                <input
                  type="text"
                  required
                  value={driveUrl}
                  onChange={(e) => setDriveUrl(e.target.value)}
                  placeholder="Paste a Google Drive image link or file ID"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-background border border-border/70 focus:border-primary focus:outline-none text-sm"
                />
                {driveUrl.trim() && (
                  <div className="mt-1.5 text-xs">
                    {isFolderUrl ? (
                      <span className="text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        That&apos;s a folder link — paste a specific image link or configure Drive Auto-Sync in Settings.
                      </span>
                    ) : extractedId ? (
                      <span className="text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        Valid Drive image detected
                      </span>
                    ) : (
                      <span className="text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        Invalid Google Drive image link or file ID
                      </span>
                    )}
                  </div>
                )}
              </div>

              <label className="flex items-center gap-2.5 text-sm text-foreground cursor-pointer select-none pt-1">
                <input
                  type="checkbox"
                  checked={isHidden}
                  onChange={(e) => setIsHidden(e.target.checked)}
                  className="rounded border-border"
                />
                <span>Make private (hide from public gallery)</span>
              </label>
            </div>

            <div className="px-5 py-3.5 border-t border-border/50 flex items-center justify-end gap-2 bg-muted/20">
              <button
                type="button"
                onClick={closeEditor}
                className="px-4 py-2 rounded-xl border border-border/70 text-sm text-muted-foreground hover:text-foreground hover:bg-accent transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={formLoading}
                className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 transition-opacity inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {formLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                {formLoading ? "Saving..." : "Save"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Quick Image Preview Modal */}
      {previewItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Gallery photo preview"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
          onClick={() => setPreviewItem(null)}
        >
          <div
            className="relative w-full max-w-3xl bg-background border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-border/50 flex items-center justify-between">
              <div className="min-w-0 flex items-center gap-2">
                <h3 className="font-semibold text-sm text-foreground truncate">
                  Photo Preview
                </h3>
                {previewItem.date && (
                  <span className="text-xs text-muted-foreground">
                    • {previewItem.date}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                aria-label="Close preview"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="relative w-full h-[55vh] bg-black/90">
              <Image
                src={getDriveGalleryImageUrl(
                  previewItem.fileId || previewItem.driveUrl,
                  1400
                )}
                alt={previewItem.description || "Preview"}
                fill
                referrerPolicy="no-referrer"
                sizes="100vw"
                className="object-contain"
              />
            </div>
            {previewItem.description && (
              <div className="px-5 py-3.5 border-t border-border/50 text-sm text-muted-foreground">
                {previewItem.description}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
