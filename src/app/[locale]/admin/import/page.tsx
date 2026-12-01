"use client";

import { useState } from "react";
import { Download, AlertCircle, CheckCircle2, Loader2, ArrowRight } from "lucide-react";

type ImportStatus = "idle" | "loading" | "success" | "duplicate" | "error";

interface ImportResult {
  listingId: string;
  listingCode: number;
  title: string;
  photosUploaded: number;
  photosFailed: number;
  warnings: string[];
  adminUrl: string;
}

interface DuplicateInfo {
  id: string;
  listingCode: number;
  title: string;
}

export default function ImportPage() {
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<ImportStatus>("idle");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [duplicate, setDuplicate] = useState<DuplicateInfo | null>(null);
  const [errorMsg, setErrorMsg] = useState("");

  const isValidUrl = /^https?:\/\/(?:www\.)?list\.am\/item\/\d+/.test(url.trim());

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isValidUrl) return;

    setStatus("loading");
    setResult(null);
    setDuplicate(null);
    setErrorMsg("");

    try {
      const res = await fetch("/api/admin/import/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim() }),
      });

      const data = await res.json();

      if (res.status === 409) {
        setDuplicate(data.existing ?? null);
        setStatus("duplicate");
        return;
      }

      if (!res.ok || !data.ok) {
        setErrorMsg(data.error ?? "Import failed. Please try again.");
        setStatus("error");
        return;
      }

      setResult(data);
      setStatus("success");
    } catch {
      setErrorMsg("Network error. Please check your connection and try again.");
      setStatus("error");
    }
  }

  function goToListing(id: string) {
    window.location.href = `/en/admin/listing/${id}`;
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-2xl mx-auto px-4 py-10">
        <div className="mb-8">
          <h1 className="text-2xl font-bold text-gray-900">Import from List.am</h1>
          <p className="mt-1 text-sm text-gray-500">
            Paste a List.am listing URL to automatically create a draft property on the website.
            The listing will be saved as a draft — review and publish it from the admin dashboard.
          </p>
        </div>

        {/* URL form */}
        <form onSubmit={handleSubmit} className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
          <label className="block text-sm font-medium text-gray-700 mb-2">
            List.am listing URL
          </label>
          <div className="flex gap-2">
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://www.list.am/item/995304523"
              className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              disabled={status === "loading"}
            />
            <button
              type="submit"
              disabled={!isValidUrl || status === "loading"}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {status === "loading" ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Importing…
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  Import
                </>
              )}
            </button>
          </div>

          {url && !isValidUrl && (
            <p className="mt-2 text-xs text-red-500">
              Please enter a valid list.am/item/… URL
            </p>
          )}

          <p className="mt-3 text-xs text-gray-400">
            Example: https://www.list.am/item/995304523
          </p>
        </form>

        {/* Loading progress */}
        {status === "loading" && (
          <div className="mt-6 bg-blue-50 border border-blue-200 rounded-xl p-5">
            <div className="flex items-center gap-3 text-blue-700">
              <Loader2 className="w-5 h-5 animate-spin shrink-0" />
              <div>
                <p className="font-medium text-sm">Importing listing…</p>
                <p className="text-xs text-blue-600 mt-0.5">
                  Fetching page → parsing data → processing photos → creating listing
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Success */}
        {status === "success" && result && (
          <div className="mt-6 bg-green-50 border border-green-200 rounded-xl p-5 space-y-4">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-green-600 shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-green-800 text-sm">Listing created successfully</p>
                <p className="text-green-700 text-sm mt-0.5 truncate">{result.title}</p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="bg-white rounded-lg border border-green-200 py-2 px-3">
                <p className="text-xs text-gray-500">Listing code</p>
                <p className="font-bold text-gray-900 text-sm">#{result.listingCode}</p>
              </div>
              <div className="bg-white rounded-lg border border-green-200 py-2 px-3">
                <p className="text-xs text-gray-500">Photos uploaded</p>
                <p className="font-bold text-gray-900 text-sm">{result.photosUploaded}</p>
              </div>
              <div className="bg-white rounded-lg border border-green-200 py-2 px-3">
                <p className="text-xs text-gray-500">Status</p>
                <p className="font-bold text-amber-600 text-sm">Draft</p>
              </div>
            </div>

            {result.photosFailed > 0 && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
                {result.photosFailed} photo{result.photosFailed !== 1 ? "s" : ""} could not be downloaded — you can add them manually.
              </p>
            )}

            {result.warnings.length > 0 && (
              <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
                <p className="font-medium mb-1">Fields that need manual review:</p>
                <ul className="list-disc list-inside space-y-0.5">
                  {result.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <button
                onClick={() => goToListing(result.listingId)}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-green-600 text-white text-sm font-medium hover:bg-green-700 transition-colors"
              >
                Review & Edit Listing
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                onClick={() => {
                  setUrl("");
                  setStatus("idle");
                  setResult(null);
                }}
                className="px-4 py-2 rounded-lg border border-gray-300 text-gray-700 text-sm hover:bg-gray-50 transition-colors"
              >
                Import another
              </button>
            </div>
          </div>
        )}

        {/* Duplicate */}
        {status === "duplicate" && duplicate && (
          <div className="mt-6 bg-amber-50 border border-amber-200 rounded-xl p-5 space-y-3">
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-amber-800 text-sm">Already imported</p>
                <p className="text-amber-700 text-sm mt-0.5">
                  This List.am listing was already imported as listing #{duplicate.listingCode}.
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => goToListing(duplicate.id)}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-amber-600 text-white text-sm font-medium hover:bg-amber-700 transition-colors"
              >
                Open existing listing
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                onClick={() => {
                  setUrl("");
                  setStatus("idle");
                  setDuplicate(null);
                }}
                className="px-4 py-2 rounded-lg border border-gray-300 text-gray-700 text-sm hover:bg-gray-50 transition-colors"
              >
                Try another URL
              </button>
            </div>
          </div>
        )}

        {/* Error */}
        {status === "error" && (
          <div className="mt-6 bg-red-50 border border-red-200 rounded-xl p-5 space-y-3">
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-red-800 text-sm">Import failed</p>
                <p className="text-red-700 text-sm mt-0.5">{errorMsg}</p>
              </div>
            </div>
            <button
              onClick={() => setStatus("idle")}
              className="text-sm text-red-700 underline hover:no-underline"
            >
              Try again
            </button>
          </div>
        )}

        {/* Info box */}
        {status === "idle" && (
          <div className="mt-6 bg-white border border-gray-200 rounded-xl p-5">
            <h2 className="text-sm font-semibold text-gray-700 mb-3">What happens during import</h2>
            <ol className="space-y-2 text-xs text-gray-600 list-decimal list-inside">
              <li>Fetches the List.am listing page</li>
              <li>Extracts property details (area, floor, renovation, amenities, etc.)</li>
              <li>Downloads and optimises all available photographs</li>
              <li>Generates an English title and description from the extracted data</li>
              <li>Translates title and description to Russian and Armenian</li>
              <li>Creates the listing as a <strong>draft</strong> in the admin dashboard</li>
            </ol>
            <div className="mt-3 pt-3 border-t border-gray-100 text-xs text-gray-500 space-y-1">
              <p>⚠ The listing is created as a draft and <strong>will not appear publicly</strong> until you publish it.</p>
              <p>⚠ The owner&apos;s phone number is not publicly available on List.am — you can add it manually in the private fields.</p>
              <p>⚠ Public listings always display only the agency contact numbers.</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
