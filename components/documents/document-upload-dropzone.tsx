"use client";

import { useState, useRef } from "react";
import { UploadCloud, CheckCircle2, AlertCircle, Loader2, Sparkles, X } from "lucide-react";

export interface ParsedPayslipItem {
  documentName: string;
  monthlyIncome: number;
  employeeName?: string;
  confidence: number;
  rawText: string;
}

interface DocumentUploadDropzoneProps {
  onIncomeExtracted?: (income: number, employer?: string) => void;
  onParsed?: (data: { monthlyIncome: number; confidence: number; rawText: string; documentName: string }) => void;
  onMultiParsed?: (data: {
    averageIncome: number;
    incomes: number[];
    employeeName?: string;
    documents: ParsedPayslipItem[];
  } | null) => void;
  requiredCount?: number;
  className?: string;
  label?: string;
}

export function DocumentUploadDropzone({
  onIncomeExtracted,
  onParsed,
  onMultiParsed,
  requiredCount = 1,
  className = "",
  label = "Upload Payslip or Tax Return (Amazon Textract OCR)",
}: DocumentUploadDropzoneProps) {
  const [dragActive, setDragActive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [items, setItems] = useState<ParsedPayslipItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isMulti = requiredCount > 1;

  const notifyMulti = (nextItems: ParsedPayslipItem[]) => {
    if (!onMultiParsed) return;
    if (nextItems.length >= requiredCount) {
      const slice = nextItems.slice(0, requiredCount);
      const incomes = slice.map((it) => it.monthlyIncome);
      const averageIncome = Math.round(incomes.reduce((a, b) => a + b, 0) / incomes.length);
      const employeeName = slice.find((it) => it.employeeName)?.employeeName;
      onMultiParsed({ averageIncome, incomes, employeeName, documents: slice });
    } else {
      onMultiParsed(null);
    }
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;

    const validTypes = ["application/pdf", "image/png", "image/jpeg", "image/jpg"];
    const selected = Array.from(files);

    if (!isMulti) {
      const file = selected[0];
      if (!validTypes.includes(file.type)) {
        setError("Please upload a PDF, PNG, or JPEG file.");
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        setError("File exceeds 5MB size limit.");
        return;
      }

      setLoading(true);
      setError(null);
      setResult(null);

      const formData = new FormData();
      formData.append("file", file);

      try {
        const res = await fetch("/api/documents/parse-income", {
          method: "POST",
          body: formData,
        });

        const json = await res.json();
        if (!res.ok || json.error) {
          throw new Error(json.error?.message || "Failed to process document");
        }

        if (!json.data?.monthlyIncome || Number(json.data.monthlyIncome) <= 0) {
          throw new Error("Could not extract a valid monthly income amount from this document. Please upload a clear payslip showing Monthly Pay / Gross Salary.");
        }

        setResult(json.data);
        if (json.data?.monthlyIncome && onIncomeExtracted) {
          onIncomeExtracted(json.data.monthlyIncome, json.data.employerName);
        }
        if (json.data && onParsed) {
          onParsed({
            monthlyIncome: Number(json.data.monthlyIncome),
            confidence: json.data.confidenceScore || json.data.confidence || 0.94,
            rawText: (json.data.rawTextSnippets || []).join(' · '),
            documentName: file.name,
          });
        }
      } catch (err: any) {
        setError(err?.message || "Amazon Textract extraction error");
      } finally {
        setLoading(false);
      }
      return;
    }

    // Multi-month mode (e.g., 6 past monthly payslips)
    const remainingSlots = requiredCount - items.length;
    if (remainingSlots <= 0) {
      setError(`All ${requiredCount} payslips are already uploaded. Clear or remove one to replace.`);
      return;
    }

    const isAllowedFile = (f: File) =>
      validTypes.includes(f.type) || /\.(pdf|png|jpe?g)$/i.test(f.name);

    const toProcess = selected.slice(0, remainingSlots);
    for (const file of toProcess) {
      if (!isAllowedFile(file)) {
        setError(`Invalid file type for ${file.name}. Please upload PDF, PNG, or JPEG.`);
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        setError(`${file.name} exceeds 10MB size limit.`);
        return;
      }
    }

    setLoading(true);
    setError(null);

    try {
      const parsedBatch: ParsedPayslipItem[] = [];
      for (const file of toProcess) {
        const formData = new FormData();
        formData.append("file", file);
        const res = await fetch("/api/documents/parse-income", {
          method: "POST",
          body: formData,
        });
        const json = await res.json();
        if (!res.ok || json.error) {
          throw new Error(`${file.name}: ${json.error?.message || "Failed to process document"}`);
        }
        if (Array.isArray(json.data?.payslips) && json.data.payslips.length > 1) {
          for (const entry of json.data.payslips) {
            if (Number(entry.monthlyIncome) > 0) {
              parsedBatch.push({
                documentName: `${entry.label} (${file.name})`,
                monthlyIncome: Number(entry.monthlyIncome),
                employeeName: json.data.employeeName,
                confidence: entry.confidenceScore || json.data.confidenceScore || 0.94,
                rawText: (json.data.rawTextSnippets || []).join(" · "),
              });
            }
          }
        } else {
          if (!json.data?.monthlyIncome || Number(json.data.monthlyIncome) <= 0) {
            throw new Error(`Could not extract a valid monthly income from ${file.name}.`);
          }
          parsedBatch.push({
            documentName: json.data?.payslips?.[0]?.label ? `${json.data.payslips[0].label} (${file.name})` : file.name,
            monthlyIncome: Number(json.data.monthlyIncome),
            employeeName: json.data.employeeName,
            confidence: json.data.confidenceScore || json.data.confidence || 0.94,
            rawText: (json.data.rawTextSnippets || []).join(" · "),
          });
        }
      }

      const nextItems = [...items, ...parsedBatch].slice(0, requiredCount);
      setItems(nextItems);
      notifyMulti(nextItems);
      if (inputRef.current) inputRef.current.value = "";
    } catch (err: any) {
      setError(err?.message || "Amazon Textract extraction error");
    } finally {
      setLoading(false);
    }
  };

  const removeItem = (idx: number) => {
    const nextItems = items.filter((_, i) => i !== idx);
    setItems(nextItems);
    setError(null);
    notifyMulti(nextItems);
  };

  const clearAll = () => {
    setItems([]);
    setError(null);
    if (inputRef.current) inputRef.current.value = "";
    notifyMulti([]);
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    handleFiles(e.dataTransfer.files);
  };

  return (
    <div className={`flex flex-col gap-2.5 ${className}`}>
      <span className="text-xs font-medium text-foreground flex items-center gap-1.5">
        <Sparkles className="size-3.5 text-primary" />
        {label}
      </span>

      <div
        onDragEnter={handleDrag}
        onDragOver={handleDrag}
        onDragLeave={handleDrag}
        onDrop={handleDrop}
        onClick={() => inputRef.current?.click()}
        className={`relative flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-4 text-center transition-all ${
          dragActive
            ? "border-primary bg-primary/5"
            : "border-border bg-muted/20 hover:border-primary/50 hover:bg-muted/40"
        } ${loading ? "pointer-events-none opacity-60" : ""}`}
      >
        <input
          ref={inputRef}
          type="file"
          multiple={isMulti}
          accept=".pdf,.png,.jpg,.jpeg"
          className="hidden"
          onChange={(e) => handleFiles(e.target.files)}
        />

        {loading ? (
          <div className="flex flex-col items-center gap-2 py-2">
            <Loader2 className="size-6 animate-spin text-primary" />
            <p className="text-xs text-muted-foreground font-medium">
              {isMulti
                ? `Extracting ${requiredCount}-month payslip data via Amazon Textract...`
                : "Extracting financial data via Amazon Textract..."}
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1.5 py-1">
            <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <UploadCloud className="size-4" />
            </div>
            <p className="text-xs font-medium text-foreground">
              {isMulti
                ? `Click to upload or drag & drop past ${requiredCount} months of payslips (${items.length}/${requiredCount})`
                : "Click to upload or drag & drop payslip / W-2"}
            </p>
            <p className="text-[10px] text-muted-foreground">
              {isMulti
                ? `Select up to ${requiredCount} PDF/PNG/JPEG files at once or one by one (max 5MB each)`
                : "PDF, PNG, JPEG up to 5MB (Auto-verifies declared income)"}
            </p>
          </div>
        )}
      </div>

      {error && (
        <div className="flex items-center gap-1.5 rounded-lg border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <AlertCircle className="size-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {isMulti && items.length > 0 && (
        <div className="rounded-lg border border-border bg-background/60 p-3 text-xs space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <span className="font-semibold text-foreground flex items-center gap-1.5">
                <CheckCircle2 className={`size-3.5 ${items.length >= requiredCount ? "text-emerald-500" : "text-amber-500"}`} />
                {items.length >= requiredCount
                  ? `All ${requiredCount} Months Verified (Avg: ₹${Math.round(items.reduce((s, i) => s + i.monthlyIncome, 0) / items.length).toLocaleString()}/mo)`
                  : `Uploaded ${items.length} of ${requiredCount} Payslips — Upload ${requiredCount - items.length} more`}
              </span>
              {items.find((it) => it.employeeName)?.employeeName && (
                <span className="text-[11px] text-emerald-400 font-medium pl-5">
                  Employee Name (OCR): {items.find((it) => it.employeeName)?.employeeName}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={clearAll}
              className="text-[11px] text-muted-foreground hover:text-destructive transition-colors shrink-0"
            >
              Clear all
            </button>
          </div>

          <div className="grid gap-1.5 sm:grid-cols-2">
            {items.map((item, idx) => (
              <div
                key={`${item.documentName}-${idx}`}
                className="flex items-center justify-between rounded border border-border/70 bg-muted/20 px-2.5 py-1.5 text-[11px]"
              >
                <span className="truncate max-w-[145px] text-muted-foreground" title={item.documentName}>
                  M{idx + 1}: {item.documentName}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="font-mono font-semibold text-emerald-500">
                    ₹{item.monthlyIncome.toLocaleString()}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeItem(idx)}
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={`Remove ${item.documentName}`}
                  >
                    <X className="size-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!isMulti && result && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-900 dark:text-emerald-300">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-semibold">
              <CheckCircle2 className="size-3.5 text-emerald-500" />
              OCR Verified Income
            </span>
            <span className="rounded bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold">
              {Math.round(result.confidenceScore * 100)}% Confidence
            </span>
          </div>

          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-base font-bold">
              ₹{result.monthlyIncome ? Number(result.monthlyIncome).toLocaleString() : "Undetected"}
            </span>
            <span className="text-[11px] text-muted-foreground">/ month verified</span>
          </div>

          {result.rawTextSnippets?.length > 0 && (
            <p className="mt-1 line-clamp-1 font-mono text-[10px] text-muted-foreground">
              Text: {result.rawTextSnippets.join(" · ")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
